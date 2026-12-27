import { GraphMailService, MAILBOX_NOT_CONNECTED } from './graph-mail.service';

const ENV = {
  AZURE_AD_TENANT_ID: 'tenant',
  MAIL_APP_CLIENT_ID: 'mail-app',
  AZURE_AD_CLIENT_ID: 'login-app',
  AZURE_AD_CLIENT_SECRET: 'secret',
  MAIL_SENDER_ADDRESS: 'noreply@alferix.com',
};

function makeService(env: Record<string, string | undefined> = ENV) {
  const config = { get: (k: string) => env[k] };
  return new GraphMailService(config as any);
}

function json(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

describe('GraphMailService', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
    jest.useFakeTimers({ advanceTimers: true });
  });
  afterEach(() => jest.useRealTimers());

  it('refuses to send without the user’s own mailbox token', async () => {
    await expect(
      makeService().send(
        {
          fromName: '',
          fromEmail: '',
          to: ['a@x.com'],
          subject: 's',
          html: 'h',
        },
        undefined,
      ),
    ).resolves.toEqual({
      ok: false,
      status: 409,
      error: MAILBOX_NOT_CONNECTED,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends from the signed-in user’s mailbox (/me) and de-duplicates recipients', async () => {
    fetchMock.mockResolvedValueOnce(json(202, {}));
    const svc = makeService();

    const res = await svc.send(
      {
        fromName: 'Aswin',
        fromEmail: 'someone.else@alferix.com',
        to: ['A@x.com', 'a@x.com', ' '],
        cc: ['a@x.com', 'c@x.com'],
        subject: 'Hi',
        html: '<p>x</p>',
      },
      'user-token',
    );

    expect(res).toEqual({ ok: true, status: 202 });
    // No app-only (client credentials) token: only the send call.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://graph.microsoft.com/v1.0/me/sendMail');
    expect(init.headers.Authorization).toBe('Bearer user-token');
    const payload = JSON.parse(init.body);
    // The request can't pick a different sender.
    expect(payload.message.from).toBeUndefined();
    expect(payload.message.toRecipients).toEqual([
      { emailAddress: { address: 'A@x.com' } },
    ]);
    expect(payload.message.ccRecipients).toEqual([
      { emailAddress: { address: 'c@x.com' } },
    ]);
  });

  it('stamps the email with the tracking header used to match bounces', async () => {
    fetchMock.mockResolvedValueOnce(json(202, {}));
    await makeService().send(
      {
        fromName: '',
        fromEmail: '',
        to: ['a@x.com'],
        subject: 's',
        html: 'h',
        trackingId: '0b6f2c1e-3f43-4d0a-9a51-1f2b3c4d5e6f',
      },
      'user-token',
    );
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.message.internetMessageHeaders).toEqual([
      {
        name: 'x-sendora-email-id',
        value: '0b6f2c1e-3f43-4d0a-9a51-1f2b3c4d5e6f',
      },
    ]);
  });

  it('retries 429', async () => {
    fetchMock
      .mockResolvedValueOnce(json(429, {}))
      .mockResolvedValueOnce(json(202, {}))
      .mockResolvedValueOnce(json(202, {}));
    const svc = makeService();
    const email = {
      fromName: '',
      fromEmail: '',
      to: ['a@x.com'],
      subject: 's',
      html: 'h',
    };

    await expect(svc.send(email, 'tok')).resolves.toEqual({
      ok: true,
      status: 202,
    });
    await expect(svc.send(email, 'tok')).resolves.toEqual({
      ok: true,
      status: 202,
    });
    // 2 attempts + 1 send.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry permission errors and surfaces Graph’s message', async () => {
    fetchMock.mockResolvedValueOnce(
      json(403, {
        error: { code: 'ErrorAccessDenied', message: 'Access is denied.' },
      }),
    );
    const res = await makeService().send(
      {
        fromName: '',
        fromEmail: '',
        to: ['a@x.com'],
        subject: 's',
        html: 'h',
      },
      'tok',
    );
    expect(res).toEqual({
      ok: false,
      status: 403,
      error: 'ErrorAccessDenied: Access is denied.',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
