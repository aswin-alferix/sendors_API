import { MailSenderService } from './mail-sender.service';
import type { OutgoingEmail } from './mail.types';

const email: OutgoingEmail = {
  fromName: 'Team',
  fromEmail: 'team@alferix.com',
  to: ['a@x.com'],
  subject: 'Hi',
  html: '<p>Hi</p>',
  trackingId: '0b6f2c1e-3f43-4d0a-9a51-1f2b3c4d5e6f',
};

describe('MailSenderService delivery tracking', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  const service = new MailSenderService({ send: jest.fn() } as any);

  beforeAll(() => {
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });
  beforeEach(() => fetchMock.mockReset());

  const sentBody = () =>
    JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<
      string,
      any
    >;

  it('tags Resend emails with our email id', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ id: 're_1' }), { status: 200 }),
    );
    const out = await service.send('resend', email, { apiKey: 're_key' });
    expect(out).toEqual({ ok: true, status: 200, id: 're_1' });
    expect(sentBody().tags).toEqual([
      { name: 'sendora_email_id', value: email.trackingId },
    ]);
  });

  it('adds a SendGrid custom arg and returns X-Message-Id', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 202,
        headers: { 'X-Message-Id': 'sg-msg-1' },
      }),
    );
    const out = await service.send('sendgrid', email, { apiKey: 'SG.key' });
    expect(out).toEqual({ ok: true, status: 202, id: 'sg-msg-1' });
    expect(sentBody().personalizations[0].custom_args).toEqual({
      sendora_email_id: email.trackingId,
    });
  });
});
