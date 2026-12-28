import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { TokenCipherService } from '../../common/crypto/token-cipher.service';
import {
  frontendOrigins,
  type EnvironmentVariables,
} from '../../config/env.validation';
import type { MicrosoftAccount } from '../../users/schemas/user.schema';
import { MicrosoftTokens, UsersService } from '../../users/users.service';

/** Sign-in plus permission to send mail as the user via Microsoft Graph. */
export const MS_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'Mail.Send',
];

const STATE_MAX_AGE_MS = 10 * 60 * 1000;
const TOKEN_EXPIRY_SKEW_MS = 60 * 1000;
const HTTP_TIMEOUT_MS = 15_000;
/** How long a checked browser token is trusted before Graph is asked again. */
const BROWSER_TOKEN_CACHE_MS = 10 * 60 * 1000;
const BROWSER_TOKEN_CACHE_MAX = 500;
const SINGLE_TENANT_ALIASES = new Set(['common', 'organizations', 'consumers']);
/** OAuth errors meaning the user must sign in to Microsoft again. */
const RECONNECT_ERRORS = new Set([
  'invalid_grant',
  'interaction_required',
  'consent_required',
]);

export type MicrosoftFlowMode = 'login' | 'connect';

/** Error codes surfaced to the frontend as ?ms_error=<code>. */
export type MicrosoftErrorCode =
  | 'not_configured'
  | 'access_denied'
  | 'invalid_state'
  | 'token_exchange_failed'
  | 'invalid_id_token'
  | 'missing_email'
  | 'account_exists'
  | 'already_linked'
  | 'session_expired'
  | 'mailbox_not_connected'
  | 'reconnect_required'
  | 'wrong_account'
  | 'server_error';

export class MicrosoftAuthError extends Error {
  constructor(
    readonly code: MicrosoftErrorCode,
    message?: string,
  ) {
    super(message ?? code);
  }
}

interface OAuthState {
  s: string; // state
  v: string; // PKCE verifier
  n: string; // nonce
  m: MicrosoftFlowMode;
  u?: string; // user id (connect mode)
  r: string; // return path
  t: number; // issued at
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_in: number;
  scope?: string;
}

interface IdTokenClaims {
  aud?: string;
  iss?: string;
  exp?: number;
  nonce?: string;
  oid?: string;
  tid?: string;
  name?: string;
  email?: string;
  preferred_username?: string;
}

export interface MicrosoftCallbackResult {
  mode: MicrosoftFlowMode;
  userId?: string;
  returnTo: string;
  account: MicrosoftAccount;
  tokens: MicrosoftTokens;
}

@Injectable()
export class MicrosoftOAuthService {
  private readonly logger = new Logger(MicrosoftOAuthService.name);
  /** sha256(token) → whose mailbox it is, so Bulk Send doesn't ask Graph on every batch. */
  private readonly browserTokens = new Map<
    string,
    { userId: string; email: string; expiresAt: number }
  >();
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  private readonly tenant: string;
  readonly redirectUri: string;

  constructor(
    config: ConfigService<EnvironmentVariables, true>,
    private readonly cipher: TokenCipherService,
    private readonly users: UsersService,
  ) {
    // ID and secret must come from the same app: the MS_* pair when its secret
    // is set, otherwise the AZURE_AD_* pair (the same Nexus-TG app that the
    // Microsoft login uses).
    const msSecret = config.get('MS_CLIENT_SECRET', { infer: true });
    const msClientId =
      config.get('NEXT_PUBLIC_AZURE_CLIENT_ID', { infer: true }) ??
      config.get('MS_CLIENT_ID', { infer: true });
    if (msSecret) {
      this.clientId = msClientId;
      this.clientSecret = msSecret;
    } else {
      this.clientId =
        config.get('AZURE_AD_CLIENT_ID', { infer: true }) ?? msClientId;
      this.clientSecret = config.get('AZURE_AD_CLIENT_SECRET', { infer: true });
    }
    this.tenant =
      config.get('MS_TENANT_ID', { infer: true }) ??
      config.get('AZURE_AD_TENANT_ID', { infer: true }) ??
      'common';
    // Default: callback goes through the Next.js /api rewrite so cookies stay first-party.
    this.redirectUri =
      config.get('MS_REDIRECT_URI', { infer: true }) ??
      `${frontendOrigins(config.get('FRONTEND_URL', { infer: true }))[0]}/api/auth/microsoft/callback`;
  }

  get isConfigured(): boolean {
    return !!(this.clientId && this.clientSecret);
  }

  /** Builds the Microsoft authorize URL and the encrypted state to store in a cookie. */
  createAuthorization(
    mode: MicrosoftFlowMode,
    returnTo: string,
    userId?: string,
  ) {
    this.assertConfigured();
    const state: OAuthState = {
      s: randomBytes(16).toString('base64url'),
      v: randomBytes(32).toString('base64url'),
      n: randomBytes(16).toString('base64url'),
      m: mode,
      u: userId,
      r: returnTo,
      t: Date.now(),
    };
    const params = new URLSearchParams({
      client_id: this.clientId!,
      response_type: 'code',
      redirect_uri: this.redirectUri,
      response_mode: 'query',
      scope: MS_SCOPES.join(' '),
      state: state.s,
      nonce: state.n,
      code_challenge: createHash('sha256').update(state.v).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return {
      url: `${this.authority}/oauth2/v2.0/authorize?${params.toString()}`,
      stateCookie: this.cipher.encrypt(JSON.stringify(state)),
    };
  }

  /** Reads the state cookie without validating the callback, for error redirects. */
  peekState(
    stateCookie: string | undefined,
  ): Pick<OAuthState, 'm' | 'r'> | null {
    try {
      return stateCookie
        ? (JSON.parse(this.cipher.decrypt(stateCookie)) as OAuthState)
        : null;
    } catch {
      return null;
    }
  }

  async handleCallback(
    query: { code?: string; state?: string; error?: string },
    stateCookie: string | undefined,
  ): Promise<MicrosoftCallbackResult> {
    this.assertConfigured();
    const state = this.peekState(stateCookie) as OAuthState | null;
    if (
      !state ||
      !query.state ||
      state.s !== query.state ||
      Date.now() - state.t > STATE_MAX_AGE_MS
    ) {
      throw new MicrosoftAuthError('invalid_state');
    }
    if (query.error) {
      throw new MicrosoftAuthError(
        query.error === 'access_denied'
          ? 'access_denied'
          : 'token_exchange_failed',
        query.error,
      );
    }
    if (!query.code) throw new MicrosoftAuthError('invalid_state');

    const tokens = await this.tokenRequest({
      grant_type: 'authorization_code',
      code: query.code,
      redirect_uri: this.redirectUri,
      code_verifier: state.v,
    });
    if (!tokens.id_token || !tokens.refresh_token) {
      throw new MicrosoftAuthError(
        'token_exchange_failed',
        'Missing id_token or refresh_token',
      );
    }

    const claims = this.validateIdToken(tokens.id_token, state.n);
    const email = (claims.email ?? claims.preferred_username ?? '')
      .trim()
      .toLowerCase();
    if (!email) throw new MicrosoftAuthError('missing_email');

    const encrypted = this.encryptTokens(tokens);
    return {
      mode: state.m,
      userId: state.u,
      returnTo: state.r,
      tokens: encrypted,
      account: {
        oid: claims.oid!,
        tid: claims.tid!,
        email,
        displayName: claims.name ?? '',
        status: 'active',
        connectedAt: new Date(),
        ...encrypted,
      },
    };
  }

  /**
   * Returns a valid Graph access token for the user's mailbox, refreshing it
   * when needed. Used by the sending pipeline.
   */
  async getAccessToken(userId: string): Promise<string> {
    return (await this.getMailbox(userId)).accessToken;
  }

  /**
   * The user's own connected mailbox: its address and a valid delegated
   * access token (refreshed when needed). Sending with this token can only
   * ever send as this user.
   */
  /**
   * The mailbox behind a Mail.Send token the browser got from MSAL (SPA
   * sign-in, no client secret). Graph says whose token it is, and it must be
   * the signed-in Sendora user, so nobody can send from someone else's mailbox.
   * The token is only used for this request and never stored.
   */
  async mailboxFromBrowserToken(
    userId: string,
    accessToken: string,
  ): Promise<{ email: string; accessToken: string }> {
    const key = createHash('sha256').update(accessToken).digest('base64url');
    const hit = this.browserTokens.get(key);
    if (hit && hit.userId === userId && hit.expiresAt > Date.now()) {
      return { email: hit.email, accessToken };
    }

    let res: Response;
    try {
      res = await fetch(
        'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName',
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        },
      );
    } catch {
      throw new MicrosoftAuthError('server_error');
    }
    // Expired, revoked, or missing User.Read: the browser must ask Microsoft again.
    if (res.status === 401 || res.status === 403) {
      throw new MicrosoftAuthError('reconnect_required');
    }
    if (!res.ok) throw new MicrosoftAuthError('server_error');
    const me = (await res.json()) as {
      id?: string;
      mail?: string | null;
      userPrincipalName?: string | null;
    };
    const email = (me.mail || me.userPrincipalName || '').toLowerCase();
    if (!email) throw new MicrosoftAuthError('missing_email');

    const user = await this.users.findById(userId);
    if (!user) throw new MicrosoftAuthError('session_expired');
    // Microsoft sign-in users: same Microsoft account (object id). Others: same email.
    const sameAccount = user.sso?.oid
      ? user.sso.oid === me.id
      : [me.mail, me.userPrincipalName].some(
          (e) => !!e && e.toLowerCase() === user.email.toLowerCase(),
        );
    if (!sameAccount) throw new MicrosoftAuthError('wrong_account');

    if (this.browserTokens.size >= BROWSER_TOKEN_CACHE_MAX) {
      this.browserTokens.clear();
    }
    this.browserTokens.set(key, {
      userId,
      email,
      expiresAt: Date.now() + BROWSER_TOKEN_CACHE_MS,
    });
    return { email, accessToken };
  }

  async getMailbox(
    userId: string,
  ): Promise<{ email: string; accessToken: string }> {
    const user = await this.users.findByIdWithMicrosoftTokens(userId);
    const ms = user?.microsoft;
    if (!ms?.refreshTokenEnc)
      throw new MicrosoftAuthError('mailbox_not_connected');
    if (ms.status === 'reconnect_required')
      throw new MicrosoftAuthError('reconnect_required');

    if (
      ms.accessTokenEnc &&
      ms.accessTokenExpiresAt &&
      ms.accessTokenExpiresAt.getTime() > Date.now()
    ) {
      return {
        email: ms.email,
        accessToken: this.cipher.decrypt(ms.accessTokenEnc),
      };
    }

    try {
      const tokens = await this.tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: this.cipher.decrypt(ms.refreshTokenEnc),
      });
      const encrypted = this.encryptTokens({
        ...tokens,
        refresh_token:
          tokens.refresh_token ?? this.cipher.decrypt(ms.refreshTokenEnc),
      });
      await this.users.updateMicrosoftTokens(userId, encrypted);
      return { email: ms.email, accessToken: tokens.access_token };
    } catch (err) {
      if (
        err instanceof MicrosoftAuthError &&
        RECONNECT_ERRORS.has(err.message)
      ) {
        await this.users.markMailboxReconnectRequired(userId);
        throw new MicrosoftAuthError('reconnect_required');
      }
      throw err;
    }
  }

  private get authority() {
    return `https://login.microsoftonline.com/${encodeURIComponent(this.tenant)}`;
  }

  private assertConfigured() {
    if (!this.isConfigured) throw new MicrosoftAuthError('not_configured');
  }

  private async tokenRequest(
    params: Record<string, string>,
  ): Promise<TokenResponse> {
    const body = new URLSearchParams({
      client_id: this.clientId!,
      client_secret: this.clientSecret!,
      scope: MS_SCOPES.join(' '),
      ...params,
    });
    const res = await fetch(`${this.authority}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as TokenResponse & {
      error?: string;
      error_description?: string;
    };
    if (!res.ok || !data.access_token) {
      this.logger.warn(
        `Microsoft token request failed: ${data.error ?? res.status} ${data.error_description?.split('\n')[0] ?? ''}`,
      );
      // message carries the OAuth error code so callers can detect invalid_grant
      throw new MicrosoftAuthError(
        'token_exchange_failed',
        data.error ?? `http_${res.status}`,
      );
    }
    return data;
  }

  /**
   * The id_token comes straight from the token endpoint over TLS, authenticated
   * with our client secret, so per OIDC Core 3.1.3.7 we validate its claims
   * rather than its signature.
   */
  private validateIdToken(
    idToken: string,
    expectedNonce: string,
  ): IdTokenClaims {
    let claims: IdTokenClaims;
    try {
      claims = JSON.parse(
        Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
      ) as IdTokenClaims;
    } catch {
      throw new MicrosoftAuthError('invalid_id_token');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const valid =
      claims.aud === this.clientId &&
      claims.nonce === expectedNonce &&
      typeof claims.exp === 'number' &&
      claims.exp > nowSec &&
      !!claims.oid &&
      !!claims.tid &&
      claims.iss === `https://login.microsoftonline.com/${claims.tid}/v2.0` &&
      (SINGLE_TENANT_ALIASES.has(this.tenant) || claims.tid === this.tenant);
    if (!valid) throw new MicrosoftAuthError('invalid_id_token');
    return claims;
  }

  private encryptTokens(
    tokens: TokenResponse & { refresh_token?: string },
  ): MicrosoftTokens {
    return {
      accessTokenEnc: this.cipher.encrypt(tokens.access_token),
      refreshTokenEnc: this.cipher.encrypt(tokens.refresh_token!),
      accessTokenExpiresAt: new Date(
        Date.now() + tokens.expires_in * 1000 - TOKEN_EXPIRY_SKEW_MS,
      ),
      scopes: (tokens.scope ?? '').split(' ').filter(Boolean),
    };
  }
}

/** Only allow same-site relative paths, to prevent open redirects. */
export function sanitizeReturnTo(value: unknown, fallback = '/'): string {
  if (typeof value !== 'string' || value.length > 300) return fallback;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\'))
    return fallback;
  return value;
}
