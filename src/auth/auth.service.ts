import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PasswordHasherService } from '../common/crypto/password-hasher.service';
import type { EnvironmentVariables } from '../config/env.validation';
import { PublicUser, UsersService } from '../users/users.service';
import type { AccessTokenPayload, ClientMeta } from './auth.types';
import type { LoginDto } from './dto/login.dto';
import type { RegisterDto } from './dto/register.dto';
import {
  MicrosoftAuthError,
  MicrosoftCallbackResult,
} from './microsoft/microsoft-oauth.service';
import { MsalTokenService } from './msal/msal-token.service';
import { SessionsService } from './sessions/sessions.service';

export interface SessionTokens {
  accessToken: string;
  accessTtlSeconds: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export interface AuthResult {
  user: PublicUser;
  session: SessionTokens;
}

const INVALID_CREDENTIALS = 'Invalid email or password';

@Injectable()
export class AuthService {
  private readonly accessTtl: number;
  /** Hashed once; verified against when the email is unknown so timing doesn't reveal accounts. */
  private dummyHash?: Promise<string>;
  /** Email domains that must sign in with Microsoft (SSO_ALLOWED_DOMAINS). */
  private readonly ssoDomains: string[];

  constructor(
    private readonly users: UsersService,
    private readonly sessions: SessionsService,
    private readonly passwords: PasswordHasherService,
    private readonly jwt: JwtService,
    config: ConfigService<EnvironmentVariables, true>,
    private readonly msal?: MsalTokenService,
  ) {
    this.accessTtl = config.get('JWT_ACCESS_TTL', { infer: true });
    const domains: unknown = config.get('SSO_ALLOWED_DOMAINS', { infer: true });
    this.ssoDomains =
      typeof domains === 'string'
        ? domains
            .split(',')
            .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
            .filter(Boolean)
        : [];
  }

  async register(dto: RegisterDto, meta: ClientMeta): Promise<AuthResult> {
    const domain = this.ssoDomainOf(dto.email);
    if (domain) {
      throw new BadRequestException(
        `@${domain} accounts sign in with Microsoft. Use "Continue with Microsoft".`,
      );
    }
    if (await this.users.findByEmail(dto.email)) {
      throw new ConflictException('An account with this email already exists');
    }
    const user = await this.users.createLocal({
      email: dto.email,
      name: dto.name,
      passwordHash: await this.passwords.hash(dto.password),
    });
    return {
      user: this.users.toPublic(user),
      session: await this.issueSession(user.id, meta),
    };
  }

  async login(dto: LoginDto, meta: ClientMeta): Promise<AuthResult> {
    const user = await this.users.findByEmail(dto.email, true);
    if (!user?.passwordHash) {
      this.dummyHash ??= this.passwords.hash('timing-equaliser');
      await this.passwords.verify(dto.password, await this.dummyHash);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    if (!(await this.passwords.verify(dto.password, user.passwordHash))) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    return {
      user: this.users.toPublic(user),
      session: await this.issueSession(user.id, meta),
    };
  }

  async refresh(
    refreshToken: string | undefined,
    meta: ClientMeta,
  ): Promise<AuthResult> {
    if (!refreshToken) throw new UnauthorizedException('Session expired');
    const { userId, refresh } = await this.sessions.rotate(refreshToken, meta);
    const user = await this.users.findById(userId);
    if (!user) {
      await this.sessions.revoke(refresh.token);
      throw new UnauthorizedException('Session expired');
    }
    return {
      user: this.users.toPublic(user),
      session: {
        accessToken: await this.signAccessToken(userId),
        accessTtlSeconds: this.accessTtl,
        refreshToken: refresh.token,
        refreshExpiresAt: refresh.expiresAt,
      },
    };
  }

  async logout(refreshToken: string | undefined) {
    if (refreshToken) await this.sessions.revoke(refreshToken);
  }

  async me(userId: string): Promise<PublicUser> {
    const user = await this.users.findById(userId);
    if (!user) throw new UnauthorizedException('Session expired');
    return this.users.toPublic(user);
  }

  /**
   * Completes a Microsoft flow.
   * - login: signs in by Microsoft identity (oid+tid), or creates a new account.
   *   Never links to an existing account by email: local emails are unverified,
   *   so auto-linking would let someone pre-register a victim's address and
   *   capture their mailbox.
   * - connect: links the mailbox to the signed-in user who started the flow.
   * Returns a session only for login mode.
   */
  async completeMicrosoft(
    result: MicrosoftCallbackResult,
    meta: ClientMeta,
  ): Promise<AuthResult | null> {
    const { account, tokens } = result;
    const owner = await this.users.findByMicrosoftIdentity(
      account.oid,
      account.tid,
    );

    if (result.mode === 'connect') {
      if (!result.userId || !(await this.users.findById(result.userId))) {
        throw new MicrosoftAuthError('session_expired');
      }
      if (owner && owner.id !== result.userId) {
        throw new MicrosoftAuthError('already_linked');
      }
      await this.users.linkMicrosoft(result.userId, account);
      return null;
    }

    if (owner) {
      await this.users.updateMicrosoftTokens(owner.id, tokens);
      const fresh = (await this.users.findById(owner.id)) ?? owner;
      return {
        user: this.users.toPublic(fresh),
        session: await this.issueSession(owner.id, meta),
      };
    }

    if (await this.users.findByEmail(account.email)) {
      throw new MicrosoftAuthError('account_exists');
    }
    const user = await this.users.createFromMicrosoft({
      email: account.email,
      name: account.displayName || account.email.split('@')[0],
      microsoft: account,
    });
    return {
      user: this.users.toPublic(user),
      session: await this.issueSession(user.id, meta),
    };
  }

  /**
   * Microsoft sign-in via MSAL (same model as Nexus /msal-login): the browser
   * signs in with Microsoft and sends the ID token; identity comes only from
   * its verified claims.
   * - Known Microsoft identity (oid+tid) → that account.
   * - Otherwise an account with the same email is linked, but only for
   *   SSO_ALLOWED_DOMAINS, where password sign-up is refused, so the address
   *   can't have been pre-registered by someone else.
   * - Otherwise a new account is created.
   */
  async msalLogin(idToken: string, meta: ClientMeta): Promise<AuthResult> {
    if (!this.msal) {
      throw new BadRequestException('Microsoft sign-in is not available');
    }
    const id = await this.msal.verify(idToken);
    if (this.ssoDomains.length && !this.ssoDomainOf(id.email)) {
      throw new ForbiddenException(
        `Only ${this.ssoDomains.map((d) => `@${d}`).join(', ')} Microsoft accounts can sign in`,
      );
    }
    const sso = { oid: id.oid, tid: id.tid, linkedAt: new Date() };

    let user = await this.users.findBySsoIdentity(id.oid, id.tid);
    if (!user) {
      const existing = await this.users.findByEmail(id.email);
      if (existing) {
        if (existing.sso || !this.ssoDomainOf(id.email)) {
          throw new ConflictException(
            'An account with this email already exists. Sign in with your password.',
          );
        }
        await this.users.linkSso(existing.id, sso);
        user = existing;
      } else {
        user = await this.users.createFromSso({
          email: id.email,
          name: id.name || nameFromEmail(id.email),
          sso,
        });
      }
    }
    return {
      user: this.users.toPublic(user),
      session: await this.issueSession(user.id, meta),
    };
  }

  /** The SSO domain an email belongs to, if it's one of SSO_ALLOWED_DOMAINS. */
  private ssoDomainOf(email: string): string | undefined {
    const domain = email.split('@').pop()?.trim().toLowerCase();
    return domain && this.ssoDomains.includes(domain) ? domain : undefined;
  }

  /** Unlinks the mailbox. Refused when it is the account's only way to sign in. */
  async disconnectMicrosoft(userId: string): Promise<PublicUser> {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    if (!user.microsoft) return this.users.toPublic(user);
    if (!user.passwordSetAt) {
      throw new BadRequestException(
        'This account signs in with Microsoft only. Set a password before disconnecting the mailbox.',
      );
    }
    await this.users.unlinkMicrosoft(userId);
    return this.me(userId);
  }

  private async issueSession(
    userId: string,
    meta: ClientMeta,
  ): Promise<SessionTokens> {
    const refresh = await this.sessions.create(userId, meta);
    return {
      accessToken: await this.signAccessToken(userId),
      accessTtlSeconds: this.accessTtl,
      refreshToken: refresh.token,
      refreshExpiresAt: refresh.expiresAt,
    };
  }

  private signAccessToken(userId: string) {
    const payload: AccessTokenPayload = { sub: userId };
    return this.jwt.signAsync(payload, { expiresIn: this.accessTtl });
  }
}

/** "john.doe@x.com" → "John Doe" when Microsoft doesn't send a display name. */
function nameFromEmail(email: string): string {
  return (
    email
      .split('@')[0]
      .split(/[._-]/)
      .filter(Boolean)
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join(' ') || email
  );
}
