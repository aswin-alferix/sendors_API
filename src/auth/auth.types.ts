import type { Request } from 'express';
import type { Role } from './roles';

export interface RequestUser {
  id: string;
  /** Set by RolesGuard on routes that check roles. */
  role?: Role;
}

export interface AuthenticatedRequest extends Request {
  user: RequestUser;
}

export interface AccessTokenPayload {
  sub: string;
}

export interface ClientMeta {
  userAgent?: string;
  ip?: string;
}
