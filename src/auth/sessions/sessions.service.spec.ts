import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';
import { hashToken, SessionsService } from './sessions.service';

const exec = <T>(value: T) => ({ exec: jest.fn().mockResolvedValue(value) });

function setup() {
  const model = {
    create: jest.fn().mockResolvedValue({}),
    findOneAndUpdate: jest.fn(),
    findOne: jest.fn(),
    updateOne: jest.fn().mockReturnValue(exec({})),
    updateMany: jest.fn().mockReturnValue(exec({})),
  };
  const config = { get: () => 30 } as unknown as ConfigService<any, true>;
  return { model, service: new SessionsService(model as any, config) };
}

describe('SessionsService', () => {
  const userId = new Types.ObjectId();

  it('stores only a hash of the refresh token', async () => {
    const { model, service } = setup();
    const { token } = await service.create(userId.toString(), {});
    const stored = model.create.mock.calls[0][0];
    expect(stored.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it('rotates a valid token into a new one', async () => {
    const { model, service } = setup();
    model.findOneAndUpdate.mockReturnValue(exec({ userId }));
    const result = await service.rotate('old', {});
    expect(result.userId).toBe(userId.toString());
    expect(result.refresh.token).not.toBe('old');
  });

  it('revokes every session when an old token is replayed', async () => {
    const { model, service } = setup();
    model.findOneAndUpdate.mockReturnValue(exec(null));
    model.findOne.mockReturnValue(
      exec({ userId, revokedAt: new Date(Date.now() - 60_000) }),
    );
    await expect(service.rotate('stolen', {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(model.updateMany).toHaveBeenCalled();
  });

  it('tolerates a concurrent refresh inside the grace window', async () => {
    const { model, service } = setup();
    model.findOneAndUpdate.mockReturnValue(exec(null));
    model.findOne.mockReturnValue(exec({ userId, revokedAt: new Date() }));
    await expect(service.rotate('raced', {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(model.updateMany).not.toHaveBeenCalled();
  });

  it('rejects unknown tokens without revoking anything', async () => {
    const { model, service } = setup();
    model.findOneAndUpdate.mockReturnValue(exec(null));
    model.findOne.mockReturnValue(exec(null));
    await expect(service.rotate('nope', {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(model.updateMany).not.toHaveBeenCalled();
  });
});
