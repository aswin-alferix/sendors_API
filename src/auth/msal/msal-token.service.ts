import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createPublicKey, type JsonWebKey } from 'node:crypto';
import type { EnvironmentVariables } from '../../config/env.validation';

/** Verified claims we use from a Microsoft ID token. */
export interface MsalIdentity {
  oid: string;
  tid: string;
  email: string;
  name: string;
}

interface IdTokenClaims {
  oid?: string;
  tid?: string;
  preferred_username?: string;
  email?: string;
  name?: string;
}

const JWKS_TTL_MS = 60 * 60 * 1000;
/** Don't refetch keys more than this often when an unknown `kid` shows up. */
const JWKS_MIN_REFETCH_MS = 5 * 60 * 1000;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Verifies an ID token the browser got from Microsoft via MSAL (same model as
 * Nexus's /msal-login): RS256 signature against the tenant's published keys,
 * audience = our SPA app (AZURE_AD_CLIENT_ID), issuer = our tenant, expiry.
 * Identity comes only from these verified claims, never from the request body.
 */
@Injectable()
export class MsalTokenService {
  private readonly logger = new Logger(MsalTokenService.name);
  private readonly clientId?: string;
  private readonly tenantId?: string;
  private keys = new Map<string, string>(); // kid -> PEM
  private keysFetchedAt = 0;
  private inflight: Promise<void> | null = null;
  private readonly jwt = new JwtService();

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.clientId = config.get('AZURE_AD_CLIENT_ID', { infer: true });
    const tenant = config.get('AZURE_AD_TENANT_ID', { infer: true });
    // A fixed issuer needs a real tenant id, not "common"/"organizations".
    this.tenantId = tenant && GUID.test(tenant) ? tenant : undefined;
  }

  get isConfigured(): boolean {
    return !!(this.clientId && this.tenantId);
  }

  async verify(idToken: string): Promise<MsalIdentity> {
    if (!this.isConfigured) {
      throw new ServiceUnavailableException(
        'Microsoft sign-in is not configured on the server (AZURE_AD_CLIENT_ID and AZURE_AD_TENANT_ID).',
      );
    }
    const kid = readKid(idToken);
    if (!kid) throw new UnauthorizedException('Invalid Microsoft credential');

    const pem = await this.keyFor(kid);
    if (!pem) throw new UnauthorizedException('Invalid Microsoft credential');

    let claims: IdTokenClaims;
    try {
      claims = await this.jwt.verifyAsync<IdTokenClaims & object>(idToken, {
        publicKey: pem,
        algorithms: ['RS256'],
        audience: this.clientId,
        issuer: `https://login.microsoftonline.com/${this.tenantId}/v2.0`,
      });
    } catch {
      // Bad signature, expired, wrong audience/issuer: fail closed as 401.
      throw new UnauthorizedException('Invalid Microsoft credential');
    }

    const email = (claims.preferred_username || claims.email || '')
      .trim()
      .toLowerCase();
    if (
      !claims.oid ||
      !claims.tid ||
      claims.tid !== this.tenantId ||
      !email.includes('@')
    ) {
      throw new UnauthorizedException(
        'Could not determine your identity from the Microsoft sign-in',
      );
    }
    return {
      oid: claims.oid,
      tid: claims.tid,
      email,
      name: (claims.name ?? '').trim(),
    };
  }

  private async keyFor(kid: string): Promise<string | undefined> {
    const stale = Date.now() - this.keysFetchedAt > JWKS_TTL_MS;
    const canRefetch = Date.now() - this.keysFetchedAt > JWKS_MIN_REFETCH_MS;
    if (stale || (!this.keys.has(kid) && canRefetch)) await this.refreshKeys();
    return this.keys.get(kid);
  }

  private refreshKeys(): Promise<void> {
    this.inflight ??= this.fetchKeys().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async fetchKeys(): Promise<void> {
    const url = `https://login.microsoftonline.com/${this.tenantId}/discovery/v2.0/keys`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as {
        keys?: Array<JsonWebKey & { kid?: string; kty?: string }>;
      };
      const next = new Map<string, string>();
      for (const jwk of body.keys ?? []) {
        if (!jwk.kid || jwk.kty !== 'RSA') continue;
        const pem = createPublicKey({ key: jwk, format: 'jwk' })
          .export({ type: 'spki', format: 'pem' })
          .toString();
        next.set(jwk.kid, pem);
      }
      this.keys = next;
      this.keysFetchedAt = Date.now();
    } catch (err) {
      this.logger.warn(
        `Couldn't fetch Microsoft signing keys: ${err instanceof Error ? err.message : String(err)}`,
      );
      if (!this.keys.size) {
        throw new ServiceUnavailableException(
          "Couldn't reach Microsoft to verify the sign-in. Try again.",
        );
      }
    }
  }
}

function readKid(token: string): string | undefined {
  const [header] = token.split('.');
  if (!header) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(header, 'base64url').toString('utf8'),
    ) as { kid?: unknown; alg?: unknown };
    return parsed.alg === 'RS256' && typeof parsed.kid === 'string'
      ? parsed.kid
      : undefined;
  } catch {
    return undefined;
  }
}
