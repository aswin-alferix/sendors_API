import type { CookieOptions, Request, Response } from 'express';

export const ACCESS_COOKIE = 'sendora_at';
export const REFRESH_COOKIE = 'sendora_rt';
export const MS_STATE_COOKIE = 'sendora_ms_oauth';
/**
 * Non-secret, JS-readable hint that a refresh session exists. Lets the
 * Next.js page guard tell "signed in, access token expired" from "signed out"
 * (the refresh cookie itself is httpOnly and path-scoped to /api/auth).
 * Never trusted for authorization — the API checks real tokens.
 */
export const SESSION_HINT_COOKIE = 'sendora_session';

/** Refresh cookie is only sent to the endpoints that need it. */
export const REFRESH_COOKIE_PATH = '/api/auth';
export const MS_STATE_COOKIE_PATH = '/api/auth/microsoft';

export function baseCookieOptions(secure: boolean): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'lax' };
}

export function setSessionCookies(
  res: Response,
  tokens: {
    accessToken: string;
    accessTtlSeconds: number;
    refreshToken: string;
    refreshExpiresAt: Date;
  },
  secure: boolean,
) {
  res.cookie(ACCESS_COOKIE, tokens.accessToken, {
    ...baseCookieOptions(secure),
    path: '/',
    maxAge: tokens.accessTtlSeconds * 1000,
  });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...baseCookieOptions(secure),
    path: REFRESH_COOKIE_PATH,
    expires: tokens.refreshExpiresAt,
  });
  res.cookie(SESSION_HINT_COOKIE, '1', {
    secure,
    sameSite: 'lax',
    path: '/',
    expires: tokens.refreshExpiresAt,
  });
}

export function clearSessionCookies(res: Response, secure: boolean) {
  res.clearCookie(ACCESS_COOKIE, { ...baseCookieOptions(secure), path: '/' });
  res.clearCookie(REFRESH_COOKIE, {
    ...baseCookieOptions(secure),
    path: REFRESH_COOKIE_PATH,
  });
  res.clearCookie(SESSION_HINT_COOKIE, { secure, sameSite: 'lax', path: '/' });
}

export function readCookie(req: Request, name: string): string | undefined {
  const value = (req.cookies as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
