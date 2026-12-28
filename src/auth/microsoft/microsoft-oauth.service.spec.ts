import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { TokenCipherService } from '../../common/crypto/token-cipher.service';
import {
  MicrosoftAuthError,
  MicrosoftOAuthService,
  sanitizeReturnTo,
} from './microsoft-oauth.service';

const env: Record<string, unknown> = {
  TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  NEXT_PUBLIC_AZURE_CLIENT_ID: 'client-123',
  MS_CLIENT_SECRET: 'secret',
  MS_TENANT_ID: 'common',
  FRONTEND_URL: 'http://localhost:3000',
};
const config = { get: (k: string) => env[k] } as unknown as ConfigService<
  any,
  true
>;
const cipher = new TokenCipherService(config);

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = (claims: object) =>
  `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`;

function setup() {
  const users = {
    findById: jest.fn(),
    findByIdWithMicrosoftTokens: jest.fn(),
    updateMicrosoftTokens: jest.fn(),
    markMailboxReconnectRequired: jest.fn(),
  };
  return {
    users,
    service: new MicrosoftOAuthService(config, cipher, users as any),
  };
}

function mockFetch(status: number, body: object) {
  return jest
    .spyOn(global, 'fetch')
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

function startFlow(
  service: MicrosoftOAuthService,
  mode: 'login' | 'connect' = 'login',
) {
  const { url, stateCookie } = service.createAuthorization(
    mode,
    '/compose',
    mode === 'connect' ? 'u1' : undefined,
  );
  const params = new URL(url).searchParams;
  return {
    params,
    stateCookie,
    state: params.get('state')!,
    nonce: params.get('nonce')!,
  };
}

const goodClaims = (nonce: string) => ({
  aud: 'client-123',
  iss: 'https://login.microsoftonline.com/tid-1/v2.0',
  tid: 'tid-1',
  oid: 'oid-1',
  exp: Math.floor(Date.now() / 1000) + 3600,
  nonce,
  name: 'Ada',
  preferred_username: 'Ada@Contoso.com',
});

afterEach(() => jest.restoreAllMocks());

describe('MicrosoftOAuthService', () => {
  it('builds an authorize URL with PKCE S256 and the Mail.Send scope', () => {
    const { service } = setup();
    const { params, stateCookie } = startFlow(service);
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('scope')).toContain('Mail.Send');
    expect(params.get('scope')).toContain('offline_access');
    expect(params.get('redirect_uri')).toBe(
      'http://localhost:3000/api/auth/microsoft/callback',
    );
    const state = JSON.parse(cipher.decrypt(stateCookie));
    expect(createHash('sha256').update(state.v).digest('base64url')).toBe(
      params.get('code_challenge'),
    );
  });

  it('reads the app ID from NEXT_PUBLIC_AZURE_CLIENT_ID, falling back to MS_CLIENT_ID', () => {
    const { params } = startFlow(setup().service);
    expect(params.get('client_id')).toBe('client-123');

    const older: Record<string, unknown> = {
      ...env,
      NEXT_PUBLIC_AZURE_CLIENT_ID: undefined,
      MS_CLIENT_ID: 'old-name-id',
    };
    const olderConfig = {
      get: (k: string) => older[k],
    } as unknown as ConfigService<any, true>;
    const svc = new MicrosoftOAuthService(olderConfig, cipher, {} as any);
    expect(svc.isConfigured).toBe(true);
    expect(startFlow(svc).params.get('client_id')).toBe('old-name-id');
  });

  it('uses the AZURE_AD_* app and tenant when the MS_* values are unset', () => {
    const azureOnly: Record<string, unknown> = {
      TOKEN_ENCRYPTION_KEY: env.TOKEN_ENCRYPTION_KEY,
      FRONTEND_URL: 'http://localhost:3000',
      AZURE_AD_CLIENT_ID: 'azure-app',
      AZURE_AD_CLIENT_SECRET: 'azure-secret',
      AZURE_AD_TENANT_ID: 'tenant-abc',
    };
    const azureConfig = {
      get: (k: string) => azureOnly[k],
    } as unknown as ConfigService<any, true>;
    const svc = new MicrosoftOAuthService(azureConfig, cipher, {} as any);
    expect(svc.isConfigured).toBe(true);
    const { url } = svc.createAuthorization('connect', '/settings', 'u1');
    expect(url).toContain('https://login.microsoftonline.com/tenant-abc/');
    expect(new URL(url).searchParams.get('client_id')).toBe('azure-app');
  });

  it('completes the callback and encrypts tokens', async () => {
    const { service } = setup();
    const { stateCookie, state, nonce } = startFlow(service);
    const fetchSpy = mockFetch(200, {
      access_token: 'AT',
      refresh_token: 'RT',
      id_token: idToken(goodClaims(nonce)),
      expires_in: 3600,
      scope: 'Mail.Send openid',
    });
    const result = await service.handleCallback(
      { code: 'c', state },
      stateCookie,
    );
    expect(result.account).toMatchObject({
      oid: 'oid-1',
      tid: 'tid-1',
      email: 'ada@contoso.com',
    });
    expect(cipher.decrypt(result.tokens.refreshTokenEnc)).toBe('RT');
    const body = fetchSpy.mock.calls[0][1]!.body as URLSearchParams;
    expect(body.get('code_verifier')).toBeTruthy();
  });

  it('rejects a mismatched state', async () => {
    const { service } = setup();
    const { stateCookie } = startFlow(service);
    await expect(
      service.handleCallback({ code: 'c', state: 'forged' }, stateCookie),
    ).rejects.toMatchObject({
      code: 'invalid_state',
    });
  });

  it('rejects an id_token with the wrong nonce or audience', async () => {
    const { service } = setup();
    for (const bad of [{ nonce: 'other' }, { aud: 'other-app' }]) {
      const { stateCookie, state, nonce } = startFlow(service);
      mockFetch(200, {
        access_token: 'AT',
        refresh_token: 'RT',
        id_token: idToken({ ...goodClaims(nonce), ...bad }),
        expires_in: 3600,
      });
      await expect(
        service.handleCallback({ code: 'c', state }, stateCookie),
      ).rejects.toMatchObject({
        code: 'invalid_id_token',
      });
    }
  });

  it('maps a user cancelling consent to access_denied', async () => {
    const { service } = setup();
    const { stateCookie, state } = startFlow(service);
    await expect(
      service.handleCallback({ error: 'access_denied', state }, stateCookie),
    ).rejects.toMatchObject({
      code: 'access_denied',
    });
  });

  describe('getAccessToken', () => {
    const mailbox = (over: object = {}) => ({
      microsoft: {
        status: 'active',
        refreshTokenEnc: cipher.encrypt('RT'),
        accessTokenEnc: cipher.encrypt('CACHED'),
        accessTokenExpiresAt: new Date(Date.now() + 600_000),
        ...over,
      },
    });

    it('returns the cached token while valid', async () => {
      const { service, users } = setup();
      users.findByIdWithMicrosoftTokens.mockResolvedValue(mailbox());
      await expect(service.getAccessToken('u1')).resolves.toBe('CACHED');
    });

    it('refreshes an expired token and stores the new one', async () => {
      const { service, users } = setup();
      users.findByIdWithMicrosoftTokens.mockResolvedValue(
        mailbox({ accessTokenExpiresAt: new Date(0) }),
      );
      mockFetch(200, {
        access_token: 'NEW',
        refresh_token: 'RT2',
        expires_in: 3600,
      });
      await expect(service.getAccessToken('u1')).resolves.toBe('NEW');
      const saved = users.updateMicrosoftTokens.mock.calls[0][1];
      expect(cipher.decrypt(saved.refreshTokenEnc)).toBe('RT2');
    });

    it('flags the mailbox for reconnection on invalid_grant', async () => {
      const { service, users } = setup();
      users.findByIdWithMicrosoftTokens.mockResolvedValue(
        mailbox({ accessTokenExpiresAt: new Date(0) }),
      );
      mockFetch(400, { error: 'invalid_grant' });
      const err = await service.getAccessToken('u1').catch((e) => e);
      expect(err).toBeInstanceOf(MicrosoftAuthError);
      expect(err.code).toBe('reconnect_required');
      expect(users.markMailboxReconnectRequired).toHaveBeenCalledWith('u1');
    });

    it('reports a missing mailbox', async () => {
      const { service, users } = setup();
      users.findByIdWithMicrosoftTokens.mockResolvedValue({});
      await expect(service.getAccessToken('u1')).rejects.toMatchObject({
        code: 'mailbox_not_connected',
      });
    });
  });
});

describe('sanitizeReturnTo', () => {
  it.each([
    ['/compose', '/compose'],
    ['/settings?tab=mail', '/settings?tab=mail'],
    ['//evil.com', '/'],
    ['https://evil.com', '/'],
    ['/\\evil.com', '/'],
    [undefined, '/'],
  ])('%s → %s', (input, expected) => {
    expect(sanitizeReturnTo(input)).toBe(expected);
  });
});

describe('MicrosoftOAuthService.mailboxFromBrowserToken (SPA sending)', () => {
  const me = {
    id: 'oid-1',
    mail: 'Ada@Contoso.com',
    userPrincipalName: 'ada@contoso.com',
  };

  it('returns the mailbox when the token belongs to the signed-in user', async () => {
    const { service, users } = setup();
    users.findById.mockResolvedValue({
      email: 'ada@contoso.com',
      sso: { oid: 'oid-1', tid: 'tid-1' },
    });
    const fetchSpy = mockFetch(200, me);
    await expect(
      service.mailboxFromBrowserToken('u1', 'browser-token'),
    ).resolves.toEqual({
      email: 'ada@contoso.com',
      accessToken: 'browser-token',
    });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url as string).toContain('graph.microsoft.com/v1.0/me');
    expect((init!.headers as Record<string, string>).Authorization).toBe(
      'Bearer browser-token',
    );

    // Checked once, then cached for the next Bulk Send batch.
    await service.mailboxFromBrowserToken('u1', 'browser-token');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('matches by email for users without a Microsoft sign-in', async () => {
    const { service, users } = setup();
    users.findById.mockResolvedValue({ email: 'ADA@contoso.com' });
    mockFetch(200, me);
    await expect(
      service.mailboxFromBrowserToken('u1', 't'),
    ).resolves.toMatchObject({ email: 'ada@contoso.com' });
  });

  it("refuses a token for someone else's mailbox", async () => {
    const { service, users } = setup();
    users.findById.mockResolvedValue({
      email: 'bob@contoso.com',
      sso: { oid: 'oid-bob', tid: 'tid-1' },
    });
    mockFetch(200, me);
    await expect(
      service.mailboxFromBrowserToken('u1', 't'),
    ).rejects.toMatchObject({ code: 'wrong_account' });
  });

  it("doesn't reuse a cached token for a different user", async () => {
    const { service, users } = setup();
    users.findById.mockResolvedValueOnce({
      email: 'ada@contoso.com',
      sso: { oid: 'oid-1', tid: 'tid-1' },
    });
    users.findById.mockResolvedValueOnce({
      email: 'bob@contoso.com',
      sso: { oid: 'oid-bob', tid: 'tid-1' },
    });
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify(me), { status: 200 })),
      );
    await service.mailboxFromBrowserToken('u1', 't');
    await expect(
      service.mailboxFromBrowserToken('u2', 't'),
    ).rejects.toMatchObject({ code: 'wrong_account' });
  });

  it('asks for a new sign-in when Graph rejects the token', async () => {
    const { service } = setup();
    mockFetch(401, { error: { code: 'InvalidAuthenticationToken' } });
    await expect(
      service.mailboxFromBrowserToken('u1', 't'),
    ).rejects.toMatchObject({ code: 'reconnect_required' });
  });
});
