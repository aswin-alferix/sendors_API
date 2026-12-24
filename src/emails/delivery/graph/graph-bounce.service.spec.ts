import { GraphBounceService } from './graph-bounce.service';

const ID = '0b6f2c1e-3f43-4d0a-9a51-1f2b3c4d5e6f';
const NDR_MIME = [
  'Content-Type: multipart/report; report-type=delivery-status; boundary=B',
  '',
  '--B',
  'Content-Type: message/delivery-status',
  '',
  'Reporting-MTA: dns;mx.outlook.com',
  '',
  'Final-Recipient: rfc822;ravi@example.com',
  'Action: failed',
  'Status: 5.1.1',
  'Diagnostic-Code: smtp;550 5.1.1 User unknown',
  '',
  '--B',
  'Content-Type: text/rfc822-headers',
  '',
  `x-sendora-email-id: ${ID}`,
  '',
  '--B--',
].join('\r\n');

const query = (value: unknown) => {
  const q = { lean: () => q, exec: () => Promise.resolve(value) };
  return q;
};
const json = (status: number, body: unknown, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers });

describe('GraphBounceService', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  const graph = {
    config: { senderAddress: 'team@alferix.com' } as unknown,
    getToken: jest.fn(),
  };
  const delivery = { applyGraph: jest.fn() };
  const config = { get: jest.fn() };
  let cursors: { findOne: jest.Mock; updateOne: jest.Mock };
  let service: GraphBounceService;
  const NOW = new Date('2026-12-03T12:00:00Z');

  beforeAll(() => {
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });
  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    graph.config = { senderAddress: 'team@alferix.com' };
    graph.getToken.mockResolvedValue('tok');
    delivery.applyGraph.mockResolvedValue('applied');
    cursors = {
      findOne: jest.fn(() =>
        query({ since: new Date('2026-12-03T10:00:00Z'), seenIds: ['old'] }),
      ),
      updateOne: jest.fn(() => query({})),
    };
    service = new GraphBounceService(
      graph as any,
      delivery as any,
      config as any,
      cursors as any,
    );
  });

  const inbox = [
    {
      id: 'old',
      subject: 'Undeliverable: seen before',
      receivedDateTime: '2026-12-03T10:00:00Z',
    },
    {
      id: 'reply',
      subject: 'Re: Welcome',
      receivedDateTime: '2026-12-03T10:01:00Z',
      singleValueExtendedProperties: [
        { id: 'String 0x001A', value: 'IPM.Note' },
      ],
    },
    {
      id: 'ndr',
      subject: 'Undeliverable: Welcome',
      receivedDateTime: '2026-12-03T10:02:00Z',
      singleValueExtendedProperties: [
        { id: 'String 0x001A', value: 'REPORT.IPM.Note.NDR' },
      ],
    },
  ];

  it('reads new Inbox mail, downloads only reports, applies them and moves the cursor', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { value: inbox }))
      .mockResolvedValueOnce(new Response(NDR_MIME, { status: 200 }));

    await expect(service.run(NOW)).resolves.toEqual({
      checked: 2,
      reports: 1,
      applied: 1,
    });

    const listUrl = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
    expect(listUrl).toContain(
      '/users/team@alferix.com/mailFolders/inbox/messages',
    );
    expect(listUrl).toContain('receivedDateTime ge 2026-12-03T10:00:00.000Z');
    expect(listUrl).toContain(
      "singleValueExtendedProperties($filter=id eq 'String 0x001A')",
    );
    expect(fetchMock.mock.calls[1][0]).toContain('/messages/ndr/$value');

    expect(delivery.applyGraph).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'graph:ndr:ravi@example.com',
        status: 'bounced',
        emailId: ID,
        recipient: 'ravi@example.com',
        error: '550 5.1.1 User unknown',
      }),
    );
    expect(cursors.updateOne).toHaveBeenCalledWith(
      { key: 'graph-ndr' },
      {
        $set: {
          since: new Date('2026-12-03T10:02:00Z'),
          seenIds: ['old', 'reply', 'ndr'],
        },
      },
      { upsert: true },
    );
  });

  it('does not move past a report it could not download', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { value: inbox }))
      .mockResolvedValueOnce(new Response('', { status: 503 }));
    await service.run(NOW);
    expect(cursors.updateOne.mock.calls[0][1].$set).toEqual({
      since: new Date('2026-12-03T10:01:00Z'),
      seenIds: ['old', 'reply'],
    });
  });

  it('warns once and pauses for an hour without Mail.Read', async () => {
    const warn = jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => undefined);
    fetchMock.mockResolvedValue(
      json(403, { error: { code: 'ErrorAccessDenied' } }),
    );

    await service.run(NOW);
    await service.run(new Date(NOW.getTime() + 10 * 60 * 1000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('Mail.Read');

    await service.run(new Date(NOW.getTime() + 61 * 60 * 1000));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does nothing when Microsoft 365 is not configured', async () => {
    graph.config = null;
    await expect(service.run(NOW)).resolves.toEqual({
      checked: 0,
      reports: 0,
      applied: 0,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
