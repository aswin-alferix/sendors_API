import {
  BadRequestException,
  ConflictException,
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

  constructor(
    private readonly users: UsersService,
    private readonly sessions: SessionsService,
    private readonly passwords: PasswordHasherService,
    private readonly jwt: JwtService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.accessTtl = config.get('JWT_ACCESS_TTL', { infer: true });
  }

  async register(dto: RegisterDto, meta: ClientMeta): Promise<AuthResult> {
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
