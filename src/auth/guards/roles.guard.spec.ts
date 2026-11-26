import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';

function context(user?: { id: string; role?: string }) {
  const req = { user };
  return {
    ctx: {
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext,
    req,
  };
}

describe('RolesGuard', () => {
  const reflector = new Reflector();
  const users = { findById: jest.fn() };
  const guard = new RolesGuard(reflector, users as any);
  let required: string[] | undefined;
  let isPublic = false;

  beforeEach(() => {
    users.findById.mockReset();
    required = ['admin'];
    isPublic = false;
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockImplementation((key: unknown) =>
        key === 'roles' ? required : isPublic,
      );
  });

  it('lets routes without @Roles through without a lookup', async () => {
    required = undefined;
    await expect(guard.canActivate(context({ id: 'u1' }).ctx)).resolves.toBe(
      true,
    );
    expect(users.findById).not.toHaveBeenCalled();
  });

  it('admits admins and records the role on the request', async () => {
    users.findById.mockResolvedValue({ role: 'admin' });
    const { ctx, req } = context({ id: 'u1' });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.user?.role).toBe('admin');
  });

  it('treats accounts created before roles existed as admins', async () => {
    users.findById.mockResolvedValue({});
    await expect(guard.canActivate(context({ id: 'u1' }).ctx)).resolves.toBe(
      true,
    );
  });

  it('refuses other roles with 403', async () => {
    users.findById.mockResolvedValue({ role: 'member' });
    await expect(
      guard.canActivate(context({ id: 'u1' }).ctx),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses deleted accounts and anonymous requests with 401', async () => {
    users.findById.mockResolvedValue(null);
    await expect(
      guard.canActivate(context({ id: 'gone' }).ctx),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(guard.canActivate(context().ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('skips the check on public routes', async () => {
    isPublic = true;
    await expect(guard.canActivate(context().ctx)).resolves.toBe(true);
  });
});
