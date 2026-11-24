import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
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

  /** Origin of the Next.js app, used for CORS and post-login redirects. */
  @IsUrl({ require_tld: false })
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

  /** Optional: Microsoft SSO and mailbox connection are disabled when unset. */
  @IsOptional()
  @IsString()
  MS_CLIENT_ID?: string;

  @IsOptional()
  @IsString()
  MS_CLIENT_SECRET?: string;

  @IsString()
  MS_TENANT_ID: string = 'common';

  /** Must match a redirect URI registered on the Entra app (Web platform). */
  @IsOptional()
  @IsUrl({ require_tld: false })
  MS_REDIRECT_URI?: string;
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
  const key = Buffer.from(validated.TOKEN_ENCRYPTION_KEY, 'base64');
  if (key.length !== 32) {
    throw new Error(
      'Invalid environment configuration:\n  - TOKEN_ENCRYPTION_KEY must be 32 bytes, base64-encoded',
    );
  }
  return validated;
}
