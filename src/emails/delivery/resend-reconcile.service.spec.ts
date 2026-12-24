import { ResendReconcileService } from './resend-reconcile.service';

describe('ResendReconcileService', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  const delivery = {
    reconcileBatch: jest.fn(),
    apply: jest.fn(),
    markSynced: jest.fn(),
  };
  const credentials = { apiKey: jest.fn() };
  const config = { get: jest.fn(() => 'test') };
  let service: ResendReconcileService;

  beforeAll(() => {
    global.fetch = fetchMock;
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  });
  afterAll(() => {
    global.fetch = realFetch;
    jest.useRealTimers();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    credentials.apiKey.mockResolvedValue('re_key');
    delivery.apply.mockResolvedValue('applied');
    service = new ResendReconcileService(
      delivery as any,
      credentials as any,
      config as any,
    );
  });

  const lastEvent = (e: string) =>
    new Response(JSON.stringify({ last_event: e }), { status: 200 });

  /** run() sleeps between requests; let fake timers through. */
  async function run() {
    const p = service.run(new Date('2026-12-03T10:00:00Z'));
    for (let i = 0; i < 20; i++) await jest.advanceTimersByTimeAsync(1000);
    return p;
  }

  it('records newer states and skips ones already known', async () => {
    delivery.reconcileBatch.mockResolvedValue([
      { id: 'e1', userId: 'u1', status: 'sent', providerMessageId: 'm1' },
      { id: 'e2', userId: 'u1', status: 'delayed', providerMessageId: 'm2' },
    ]);
    fetchMock
      .mockResolvedValueOnce(lastEvent('bounced'))
      .mockResolvedValueOnce(lastEvent('delivery_delayed'));

    await expect(run()).resolves.toEqual({ checked: 2, updated: 1 });
    expect(delivery.apply).toHaveBeenCalledTimes(1);
    expect(delivery.apply).toHaveBeenCalledWith(
      'u1',
      'resend',
      expect.objectContaining({
        eventId: 'sync:bounced',
        status: 'bounced',
        emailId: 'e1',
      }),
    );
    expect(delivery.markSynced).toHaveBeenCalledTimes(2);
    expect(credentials.apiKey).toHaveBeenCalledTimes(1); // cached per user
  });

  it('stops the pass when Resend rate-limits', async () => {
    delivery.reconcileBatch.mockResolvedValue([
      { id: 'e1', userId: 'u1', status: 'sent', providerMessageId: 'm1' },
      { id: 'e2', userId: 'u1', status: 'sent', providerMessageId: 'm2' },
    ]);
    fetchMock.mockResolvedValue(new Response('{}', { status: 429 }));
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(delivery.markSynced).not.toHaveBeenCalled();
  });

  it('marks emails synced when the user no longer has a key', async () => {
    credentials.apiKey.mockResolvedValue(undefined);
    delivery.reconcileBatch.mockResolvedValue([
      { id: 'e1', userId: 'u1', status: 'sent', providerMessageId: 'm1' },
    ]);
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(delivery.markSynced).toHaveBeenCalledWith(
      'u1',
      'e1',
      expect.any(Date),
    );
  });
});
