import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AuthService } from './auth.service';

const identity = {
  oid: 'oid-1',
  tid: 'tenant-1',
  email: 'aswin.lakshmanan@alferix.com',
  name: 'Aswin Lakshmanan',
};

function setup(domains: string | undefined = 'alferix.com') {
  const users = {
    findBySsoIdentity: jest.fn().mockResolvedValue(null),
    findByEmail: jest.fn().mockResolvedValue(null),
    linkSso: jest.fn(),
    createFromSso: jest.fn(),
    createLocal: jest.fn(),
    toPublic: jest.fn((u: { id: string }) => ({ id: u.id })),
  };
  const sessions = {
    create: jest.fn().mockResolvedValue({
      token: 'rt',
      expiresAt: new Date(Date.now() + 1e7),
    }),
  };
  const passwords = {
    hash: jest.fn().mockResolvedValue('h'),
    verify: jest.fn(),
  };
  const jwt = { signAsync: jest.fn().mockResolvedValue('at') };
  const config = {
    get: (k: string) => (k === 'SSO_ALLOWED_DOMAINS' ? domains : 900),
  };
  const msal = { verify: jest.fn().mockResolvedValue(identity) };
  const service = new AuthService(
    users as any,
    sessions as any,
    passwords,
    jwt as any,
    config as any,
    msal as any,
  );
  return { service, users, msal };
}

describe('AuthService.msalLogin', () => {
  it('signs in a known Microsoft identity', async () => {
    const { service, users } = setup();
    users.findBySsoIdentity.mockResolvedValue({ id: 'u1' });
    const res = await service.msalLogin('tok', {});
    expect(res.user).toEqual({ id: 'u1' });
    expect(res.session.accessToken).toBe('at');
    expect(users.createFromSso).not.toHaveBeenCalled();
  });

  it('creates an account on first sign-in', async () => {
    const { service, users } = setup();
    users.createFromSso.mockResolvedValue({ id: 'new' });
    await service.msalLogin('tok', {});
    expect(users.createFromSso).toHaveBeenCalledWith({
      email: 'aswin.lakshmanan@alferix.com',
      name: 'Aswin Lakshmanan',
      sso: expect.objectContaining({ oid: 'oid-1', tid: 'tenant-1' }),
    });
  });

  it('links an existing password account in an SSO domain', async () => {
    const { service, users } = setup();
    users.findByEmail.mockResolvedValue({ id: 'u2' });
    const res = await service.msalLogin('tok', {});
    expect(users.linkSso).toHaveBeenCalledWith(
      'u2',
      expect.objectContaining({ oid: 'oid-1' }),
    );
    expect(res.user).toEqual({ id: 'u2' });
  });

  it('never links by email outside SSO domains', async () => {
    const { service, users } = setup('');
    users.findByEmail.mockResolvedValue({ id: 'u2' });
    await expect(service.msalLogin('tok', {})).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(users.linkSso).not.toHaveBeenCalled();
  });

  it('refuses to relink an account that already has another Microsoft identity', async () => {
    const { service, users } = setup();
    users.findByEmail.mockResolvedValue({ id: 'u2', sso: { oid: 'other' } });
    await expect(service.msalLogin('tok', {})).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('admits only allowed domains', async () => {
    const { service, msal, users } = setup('alferix.com');
    msal.verify.mockResolvedValue({ ...identity, email: 'guest@gmail.com' });
    await expect(service.msalLogin('tok', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(users.findByEmail).not.toHaveBeenCalled();
  });

  it('blocks password sign-up for SSO domains', async () => {
    const { service, users } = setup(' @Alferix.com , other.org ');
    await expect(
      service.register(
        { name: 'X', email: 'someone@alferix.com', password: 'password1' },
        {},
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(users.createLocal).not.toHaveBeenCalled();
  });
});
