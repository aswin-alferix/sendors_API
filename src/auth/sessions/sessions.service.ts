import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { createHash, randomBytes } from 'node:crypto';
import type { EnvironmentVariables } from '../../config/env.validation';
import type { ClientMeta } from '../auth.types';
import { Session } from './session.schema';

/** Two tabs refreshing at once is normal; treat reuse inside this window as benign. */
const REUSE_GRACE_MS = 30_000;

export interface IssuedRefreshToken {
  token: string;
  expiresAt: Date;
}

@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);
  private readonly ttlMs: number;

  constructor(
    @InjectModel(Session.name) private readonly sessions: Model<Session>,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.ttlMs =
      config.get('REFRESH_TTL_DAYS', { infer: true }) * 24 * 60 * 60 * 1000;
  }

  async create(userId: string, meta: ClientMeta): Promise<IssuedRefreshToken> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + this.ttlMs);
    await this.sessions.create({
      userId: new Types.ObjectId(userId),
      tokenHash: hashToken(token),
      expiresAt,
      userAgent: meta.userAgent?.slice(0, 300),
      ip: meta.ip,
    });
    return { token, expiresAt };
  }

  /** Exchanges a refresh token for a new one. Returns the owning user id. */
  async rotate(
    token: string,
    meta: ClientMeta,
  ): Promise<{ userId: string; refresh: IssuedRefreshToken }> {
    const now = new Date();
    // Atomically claim the session so concurrent requests can't both rotate it.
    const claimed = await this.sessions
      .findOneAndUpdate(
        {
          tokenHash: hashToken(token),
          revokedAt: { $exists: false },
          expiresAt: { $gt: now },
        },
        { $set: { revokedAt: now } },
      )
      .exec();

    if (!claimed) {
      await this.handleInvalidToken(token);
      throw new UnauthorizedException('Session expired');
    }

    const userId = claimed.userId.toString();
    const refresh = await this.create(userId, meta);
    return { userId, refresh };
  }

  async revoke(token: string) {
    await this.sessions
      .updateOne(
        { tokenHash: hashToken(token), revokedAt: { $exists: false } },
        { $set: { revokedAt: new Date() } },
      )
      .exec();
  }

  async revokeAllForUser(userId: string) {
    await this.sessions
      .updateMany(
        { userId: new Types.ObjectId(userId), revokedAt: { $exists: false } },
        { $set: { revokedAt: new Date() } },
      )
      .exec();
  }

  /**
   * A revoked token being presented again outside the grace window suggests it
   * was stolen: end every session for that user.
   */
  private async handleInvalidToken(token: string) {
    const existing = await this.sessions
      .findOne({ tokenHash: hashToken(token) })
      .exec();
    if (!existing?.revokedAt) return;
    if (Date.now() - existing.revokedAt.getTime() <= REUSE_GRACE_MS) return;
    this.logger.warn(
      `Refresh token reuse detected for user ${existing.userId.toString()}; revoking all sessions`,
    );
    await this.revokeAllForUser(existing.userId.toString());
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
