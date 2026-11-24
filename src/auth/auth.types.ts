import type { Request } from 'express';

export interface RequestUser {
  id: string;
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
