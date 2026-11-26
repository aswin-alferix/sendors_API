import { SetMetadata } from '@nestjs/common';

/**
 * Account roles. Only `admin` exists today and every account is created as
 * an admin. To add one (e.g. 'member'), append it here, then list it in
 * @Roles(...) on the routes it may use.
 */
export const ROLES = ['admin'] as const;
export type Role = (typeof ROLES)[number];
export const DEFAULT_ROLE: Role = 'admin';

export const ROLES_KEY = 'roles';

/** Restrict a controller or route to users holding one of these roles. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
