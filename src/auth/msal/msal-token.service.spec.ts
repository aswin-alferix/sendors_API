import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { generateKeyPairSync } from 'node:crypto';
import { MsalTokenService } from './msal-token.service';

const TENANT = '11111111-2222-3333-4444-555555555555';
const CLIENT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const ISSUER = `https://login.microsoftonline.com/${TENANT}/v2.0`;

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = {
  keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', kty: 'RSA' }],
};

const signer = new JwtService();
function idToken(
  claims: Record<string, unknown> = {},
  opts: { kid?: string; key?: string; audience?: string; issuer?: string } = {},
) {
  return signer.sign(
    {
      oid: 'oid-1',
      tid: TENANT,
      preferred_username: 'Aswin.Lakshmanan@Alferix.com',
      name: 'Aswin Lakshmanan',
      ...claims,
    },
    {
      privateKey:
        opts.key ??
        privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
      algorithm: 'RS256',
      keyid: opts.kid ?? 'k1',
      audience: opts.audience ?? CLIENT,
      issuer: opts.issuer ?? ISSUER,
      expiresIn: '1h',
    },
  );
}

function makeService(env: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    AZURE_AD_CLIENT_ID: CLIENT,
    AZURE_AD_TENANT_ID: TENANT,
    ...env,
  };
  return new MsalTokenService({ get: (k: string) => values[k] } as any);
}

describe('MsalTokenService', () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve(jwks),
    });
    global.fetch = fetchMock;
  });

  it('returns verified identity with a lowercased email', async () => {
    const svc = makeService();
    await expect(svc.verify(idToken())).resolves.toEqual({
      oid: 'oid-1',
      tid: TENANT,
      email: 'aswin.lakshmanan@alferix.com',
      name: 'Aswin Lakshmanan',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `https://login.microsoftonline.com/${TENANT}/discovery/v2.0/keys`,
      expect.anything(),
    );
  });

  it('caches signing keys between sign-ins', async () => {
    const svc = makeService();
    await svc.verify(idToken());
    await svc.verify(idToken());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another app (audience)', idToken({}, { audience: 'someone-else' })],
    [
      'another tenant (issuer)',
      idToken({}, { issuer: 'https://login.microsoftonline.com/evil/v2.0' }),
    ],
    [
      'a forged signature',
      idToken(
        {},
        {
          key: other.privateKey
            .export({ type: 'pkcs1', format: 'pem' })
            .toString(),
        },
      ),
    ],
    ['an unknown key id', idToken({}, { kid: 'nope' })],
    ['no oid claim', idToken({ oid: undefined })],
    ['a different tid claim', idToken({ tid: 'x' })],
    ['garbage', 'not.a.token'],
  ])('rejects a token from %s', async (_label, token) => {
    await expect(makeService().verify(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects expired tokens', async () => {
    const expired = signer.sign(
      { oid: 'o', tid: TENANT, preferred_username: 'a@alferix.com', exp: 1 },
      {
        privateKey: privateKey
          .export({ type: 'pkcs1', format: 'pem' })
          .toString(),
        algorithm: 'RS256',
        keyid: 'k1',
        audience: CLIENT,
        issuer: ISSUER,
      },
    );
    await expect(makeService().verify(expired)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('is unavailable without a real tenant id', async () => {
    const svc = makeService({ AZURE_AD_TENANT_ID: 'common' });
    expect(svc.isConfigured).toBe(false);
    await expect(svc.verify(idToken())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
