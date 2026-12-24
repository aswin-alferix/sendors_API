import { GRAPH_NOT_CONFIGURED, GraphMailService } from './graph-mail.service';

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

  it('is disabled when any setting is missing', async () => {
    const svc = makeService({ ...ENV, AZURE_AD_CLIENT_SECRET: undefined });
    expect(svc.config).toBeNull();
    await expect(
      svc.send({
        fromName: '',
        fromEmail: '',
        to: ['a@x.com'],
        subject: 's',
        html: 'h',
      }),
    ).resolves.toEqual({ ok: false, status: 503, error: GRAPH_NOT_CONFIGURED });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('prefers MAIL_APP_CLIENT_ID, sends from the configured mailbox and de-duplicates recipients', async () => {
    fetchMock
      .mockResolvedValueOnce(
        json(200, { access_token: 'tok', expires_in: 3600 }),
      )
      .mockResolvedValueOnce(json(202, {}));
    const svc = makeService();

    const res = await svc.send({
      fromName: 'Aswin',
      fromEmail: 'whatever@x.com',
      to: ['A@x.com', 'a@x.com', ' '],
      cc: ['a@x.com', 'c@x.com'],
      subject: 'Hi',
      html: '<p>x</p>',
    });

    expect(res).toEqual({ ok: true, status: 202 });
    const tokenBody = String(fetchMock.mock.calls[0][1].body);
    expect(tokenBody).toContain('client_id=mail-app');
    expect(tokenBody).toContain('grant_type=client_credentials');
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe(
      'https://graph.microsoft.com/v1.0/users/noreply%40alferix.com/sendMail',
    );
    const payload = JSON.parse(init.body);
    expect(payload.message.from.emailAddress).toEqual({
      name: 'Aswin',
      address: 'noreply@alferix.com',
    });
    expect(payload.message.toRecipients).toEqual([
      { emailAddress: { address: 'A@x.com' } },
    ]);
    expect(payload.message.ccRecipients).toEqual([
      { emailAddress: { address: 'c@x.com' } },
    ]);
  });

  it('stamps the email with the tracking header used to match bounces', async () => {
    fetchMock
      .mockResolvedValueOnce(
        json(200, { access_token: 'tok', expires_in: 3600 }),
      )
      .mockResolvedValueOnce(json(202, {}));
    await makeService().send({
      fromName: '',
      fromEmail: '',
      to: ['a@x.com'],
      subject: 's',
      html: 'h',
      trackingId: '0b6f2c1e-3f43-4d0a-9a51-1f2b3c4d5e6f',
    });
    const payload = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(payload.message.internetMessageHeaders).toEqual([
      {
        name: 'x-sendora-email-id',
        value: '0b6f2c1e-3f43-4d0a-9a51-1f2b3c4d5e6f',
      },
    ]);
  });

  it('retries 429 and reuses the cached token', async () => {
    fetchMock
      .mockResolvedValueOnce(
        json(200, { access_token: 'tok', expires_in: 3600 }),
      )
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

    await expect(svc.send(email)).resolves.toEqual({ ok: true, status: 202 });
    await expect(svc.send(email)).resolves.toEqual({ ok: true, status: 202 });
    // 1 token + 2 attempts + 1 send; no second token request.
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('does not retry permission errors and surfaces Graph’s message', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { access_token: 'tok' }))
      .mockResolvedValueOnce(
        json(403, {
          error: { code: 'ErrorAccessDenied', message: 'Access is denied.' },
        }),
      );
    const res = await makeService().send({
      fromName: '',
      fromEmail: '',
      to: ['a@x.com'],
      subject: 's',
      html: 'h',
    });
    expect(res).toEqual({
      ok: false,
      status: 403,
      error: 'ErrorAccessDenied: Access is denied.',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
