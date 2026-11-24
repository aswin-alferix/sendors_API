import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import {
  MicrosoftAuthError,
  MicrosoftCallbackResult,
} from './microsoft/microsoft-oauth.service';

const doc = (over: Record<string, unknown> = {}) => ({
  id: 'u1',
  email: 'a@x.com',
  name: 'A',
  ...over,
});

function setup() {
  const users = {
    findByEmail: jest.fn().mockResolvedValue(null),
    findById: jest.fn(),
    findByMicrosoftIdentity: jest.fn().mockResolvedValue(null),
    createLocal: jest.fn().mockImplementation((d) => Promise.resolve(doc(d))),
    createFromMicrosoft: jest
      .fn()
      .mockImplementation((d) => Promise.resolve(doc({ id: 'new', ...d }))),
    linkMicrosoft: jest.fn(),
    updateMicrosoftTokens: jest.fn(),
    unlinkMicrosoft: jest.fn(),
    toPublic: jest
      .fn()
      .mockImplementation((u) => ({ id: u.id, email: u.email })),
  };
  const sessions = {
    create: jest.fn().mockResolvedValue({ token: 'rt', expiresAt: new Date() }),
    rotate: jest.fn(),
    revoke: jest.fn(),
  };
  const passwords = {
    hash: jest.fn().mockResolvedValue('hashed'),
    verify: jest.fn().mockResolvedValue(false),
  };
  const jwt = { signAsync: jest.fn().mockResolvedValue('at') };
  const config = { get: () => 900 } as unknown as ConfigService<any, true>;
  const service = new AuthService(
    users as any,
    sessions as any,
    passwords,
    jwt as any,
    config,
  );
  return { service, users, sessions, passwords };
}

const msResult = (
  over: Partial<MicrosoftCallbackResult> = {},
): MicrosoftCallbackResult => ({
  mode: 'login',
  returnTo: '/',
  account: {
    oid: 'oid-1',
    tid: 'tid-1',
    email: 'ms@x.com',
    displayName: 'MS User',
    scopes: [],
    status: 'active',
    connectedAt: new Date(),
  },
  tokens: {
    refreshTokenEnc: 'r',
    accessTokenEnc: 'a',
    accessTokenExpiresAt: new Date(),
    scopes: [],
  },
  ...over,
});

describe('AuthService — local', () => {
  it('registers a new user, hashing the password, and starts a session', async () => {
    const { service, users, passwords } = setup();
    const result = await service.register(
      { name: 'A', email: 'a@x.com', password: 'password1' },
      {},
    );
    expect(passwords.hash).toHaveBeenCalledWith('password1');
    expect(users.createLocal).toHaveBeenCalledWith(
      expect.objectContaining({ passwordHash: 'hashed' }),
    );
    expect(result.session.accessToken).toBe('at');
  });

  it('rejects registering an existing email', async () => {
    const { service, users } = setup();
    users.findByEmail.mockResolvedValue(doc());
    await expect(
      service.register(
        { name: 'A', email: 'a@x.com', password: 'password1' },
        {},
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('gives the same error for unknown email and wrong password', async () => {
    const { service, users, passwords } = setup();
    const unknown = service.login({ email: 'no@x.com', password: 'p' }, {});
    await expect(unknown).rejects.toThrow('Invalid email or password');
    expect(passwords.verify).toHaveBeenCalled(); // timing equaliser ran

    users.findByEmail.mockResolvedValue(doc({ passwordHash: 'h' }));
    await expect(
      service.login({ email: 'a@x.com', password: 'bad' }, {}),
    ).rejects.toThrow('Invalid email or password');
  });

  it('refuses password login for Microsoft-only accounts', async () => {
    const { service, users } = setup();
    users.findByEmail.mockResolvedValue(doc({ passwordHash: undefined }));
    await expect(
      service.login({ email: 'a@x.com', password: 'x' }, {}),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('logs in with the right password', async () => {
    const { service, users, passwords } = setup();
    users.findByEmail.mockResolvedValue(doc({ passwordHash: 'h' }));
    passwords.verify.mockResolvedValue(true);
    await expect(
      service.login({ email: 'a@x.com', password: 'ok' }, {}),
    ).resolves.toHaveProperty('session');
  });
});

describe('AuthService — Microsoft', () => {
  it('signs in an existing linked user and refreshes their tokens', async () => {
    const { service, users } = setup();
    users.findByMicrosoftIdentity.mockResolvedValue(doc({ id: 'owner' }));
    users.findById.mockResolvedValue(doc({ id: 'owner' }));
    const result = await service.completeMicrosoft(msResult(), {});
    expect(users.updateMicrosoftTokens).toHaveBeenCalledWith(
      'owner',
      expect.any(Object),
    );
    expect(result?.user.id).toBe('owner');
  });

  it('never auto-links to an existing local account with the same email', async () => {
    const { service, users } = setup();
    users.findByEmail.mockResolvedValue(doc({ email: 'ms@x.com' }));
    await expect(
      service.completeMicrosoft(msResult(), {}),
    ).rejects.toMatchObject({ code: 'account_exists' });
    expect(users.linkMicrosoft).not.toHaveBeenCalled();
    expect(users.createFromMicrosoft).not.toHaveBeenCalled();
  });

  it('creates a new account on first Microsoft sign-in', async () => {
    const { service, users } = setup();
    const result = await service.completeMicrosoft(msResult(), {});
    expect(users.createFromMicrosoft).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'ms@x.com', name: 'MS User' }),
    );
    expect(result?.session.refreshToken).toBe('rt');
  });

  it('connects a mailbox to the signed-in user without starting a session', async () => {
    const { service, users, sessions } = setup();
    users.findById.mockResolvedValue(doc({ id: 'me' }));
    const result = await service.completeMicrosoft(
      msResult({ mode: 'connect', userId: 'me' }),
      {},
    );
    expect(result).toBeNull();
    expect(users.linkMicrosoft).toHaveBeenCalledWith(
      'me',
      expect.objectContaining({ oid: 'oid-1' }),
    );
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('refuses to connect a mailbox that belongs to another user', async () => {
    const { service, users } = setup();
    users.findById.mockResolvedValue(doc({ id: 'me' }));
    users.findByMicrosoftIdentity.mockResolvedValue(
      doc({ id: 'someone-else' }),
    );
    const err = await service
      .completeMicrosoft(msResult({ mode: 'connect', userId: 'me' }), {})
      .catch((e) => e);
    expect(err).toBeInstanceOf(MicrosoftAuthError);
    expect(err.code).toBe('already_linked');
  });

  it('refuses to disconnect the only sign-in method', async () => {
    const { service, users } = setup();
    users.findById.mockResolvedValue(
      doc({ microsoft: { oid: 'o' }, passwordSetAt: undefined }),
    );
    await expect(service.disconnectMicrosoft('u1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(users.unlinkMicrosoft).not.toHaveBeenCalled();
  });
});
