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
  MS_CLIENT_ID: 'client-123',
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
