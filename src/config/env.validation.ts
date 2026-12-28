import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  isURL,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

export enum NodeEnv {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

/**
 * Every environment variable the API reads. Validated once at startup so a
 * misconfigured deployment fails fast instead of at the first request.
 */
export class EnvironmentVariables {
  @IsEnum(NodeEnv)
  NODE_ENV: NodeEnv = NodeEnv.Development;

  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 8000;

  /**
   * Origin(s) of the Next.js app, comma-separated, e.g.
   * "http://localhost:3000, http://localhost:3001". All are allowed by CORS;
   * the first is used for post-login redirects.
   */
  @IsString()
  FRONTEND_URL: string = 'http://localhost:3000';

  /** Express "trust proxy" setting; "loopback" trusts the local Next.js rewrite. */
  @IsString()
  TRUST_PROXY: string = 'loopback';

  @IsString()
  MONGODB_URI!: string;

  @IsString()
  @MinLength(32, {
    message: 'JWT_ACCESS_SECRET must be at least 32 characters',
  })
  JWT_ACCESS_SECRET!: string;

  /** Access-token lifetime in seconds. */
  @IsInt()
  @Min(60)
  JWT_ACCESS_TTL: number = 900;

  /** Refresh-session lifetime in days. */
  @IsInt()
  @Min(1)
  @Max(90)
  REFRESH_TTL_DAYS: number = 30;

  /** Base64-encoded 32-byte key used to encrypt Microsoft tokens at rest. */
  @IsString()
  TOKEN_ENCRYPTION_KEY!: string;

  /**
   * Entra app (client) ID for connecting each user's mailbox: the same app ID
   * the UI uses. Optional: when this and MS_CLIENT_SECRET are unset, the
   * AZURE_AD_CLIENT_ID / AZURE_AD_CLIENT_SECRET pair is used instead.
   */
  @IsOptional()
  @IsString()
  NEXT_PUBLIC_AZURE_CLIENT_ID?: string;

  /** Older name for NEXT_PUBLIC_AZURE_CLIENT_ID, still read if that one is unset. */
  @IsOptional()
  @IsString()
  MS_CLIENT_ID?: string;

  @IsOptional()
  @IsString()
  MS_CLIENT_SECRET?: string;

  /** Tenant for connecting mailboxes; falls back to AZURE_AD_TENANT_ID, then "common". */
  @IsOptional()
  @IsString()
  MS_TENANT_ID?: string;

  /** Must match a redirect URI registered on the Entra app (Web platform). */
  @IsOptional()
  @IsUrl({ require_tld: false })
  MS_REDIRECT_URI?: string;

  /**
   * Optional, comma-separated, e.g. "alferix.com". When set, Microsoft sign-in
   * (/auth/msal-login) only admits these email domains, and password sign-up
   * is refused for them, so nobody can pre-register a colleague's address.
   */
  @IsOptional()
  @IsString()
  SSO_ALLOWED_DOMAINS?: string;

  /** Optional database name; overrides the one in MONGODB_URI (the UI used "sendora"). */
  @IsOptional()
  @IsString()
  MONGODB_DB?: string;

  /**
   * Optional: Microsoft 365 sending (app-only Graph, client credentials).
   * Sends from MAIL_SENDER_ADDRESS. The app needs the Graph *Application*
   * permission Mail.Send with admin consent. Disabled when unset.
   */
  @IsOptional()
  @IsString()
  AZURE_AD_TENANT_ID?: string;

  /** App used for mail; falls back to AZURE_AD_CLIENT_ID. */
  @IsOptional()
  @IsString()
  MAIL_APP_CLIENT_ID?: string;

  @IsOptional()
  @IsString()
  AZURE_AD_CLIENT_ID?: string;

  @IsOptional()
  @IsString()
  AZURE_AD_CLIENT_SECRET?: string;

  @IsOptional()
  @IsEmail()
  MAIL_SENDER_ADDRESS?: string;

  /**
   * Optional: OpenAI key for template images (generate from a prompt, or edit
   * an uploaded image). The "Generate" button is disabled when unset.
   */
  @IsOptional()
  @IsString()
  OPENAI_API_KEY?: string;

  /**
   * Microsoft 365 bounce tracking: reads delivery reports from the
   * MAIL_SENDER_ADDRESS Inbox (needs the Graph Application permission
   * Mail.Read). On whenever Microsoft 365 sending is configured; set to
   * "false" to turn it off.
   */
  @IsOptional()
  @IsIn(['true', 'false'])
  GRAPH_BOUNCE_TRACKING?: 'true' | 'false';

  /**
   * Optional: public URL of this API (e.g. https://api.sendora.example.com),
   * used to register Resend/SendGrid delivery webhooks when a user saves a key.
   * Leave unset locally: registration is skipped and Resend emails are still
   * updated by the reconcile job every 10 minutes.
   */
  @IsOptional()
  @IsUrl({ require_tld: false, require_protocol: true })
  WEBHOOK_BASE_URL?: string;

  /** OpenAI image model used for generate and edit. */
  @IsString()
  OPENAI_IMAGE_MODEL: string = 'gpt-image-2';
}

/** Splits FRONTEND_URL into a list of origins (trimmed, no trailing slash). */
export function frontendOrigins(value: string): string[] {
  return value
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter((o) => o.length > 0);
}

export function validateEnv(config: Record<string, unknown>) {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });
  if (errors.length > 0) {
    const details = errors
      .map((e) => Object.values(e.constraints ?? {}).join(', '))
      .join('\n  - ');
    throw new Error(`Invalid environment configuration:\n  - ${details}`);
  }
  const origins = frontendOrigins(validated.FRONTEND_URL);
  if (
    origins.length === 0 ||
    origins.some(
      (o) =>
        !isURL(o, {
          require_tld: false,
          require_protocol: true,
          protocols: ['http', 'https'],
        }),
    )
  ) {
    throw new Error(
      'Invalid environment configuration:\n  - FRONTEND_URL must be one or more http(s) URLs, comma-separated',
    );
  }
  const key = Buffer.from(validated.TOKEN_ENCRYPTION_KEY, 'base64');
  if (key.length !== 32) {
    throw new Error(
      'Invalid environment configuration:\n  - TOKEN_ENCRYPTION_KEY must be 32 bytes, base64-encoded',
    );
  }
  return validated;
}
