import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UsersService } from '../../users/users.service';
import type { AuthenticatedRequest } from '../auth.types';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { DEFAULT_ROLE, ROLES_KEY, type Role } from '../roles';

/**
 * Global guard, runs after JwtAuthGuard. Routes marked @Roles(...) need the
 * signed-in user to hold one of those roles. The role is read from the
 * database on each request, so a role change applies immediately rather
 * than when the 15-minute access token expires.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly users: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required?.length) return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.user) throw new UnauthorizedException('Not signed in');

    const user = await this.users.findById(req.user.id);
    if (!user) throw new UnauthorizedException('Account not found');
    const role: Role = user.role ?? DEFAULT_ROLE;
    if (!required.includes(role)) {
      throw new ForbiddenException("You don't have access to this");
    }
    req.user.role = role;
    return true;
  }
}
