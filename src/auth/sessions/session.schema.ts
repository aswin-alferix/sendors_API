import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/**
 * A refresh session. Only the SHA-256 hash of the refresh token is stored.
 * Rotated tokens keep `revokedAt` until expiry so reuse can be detected.
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'sessions',
})
export class Session {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  userId!: Types.ObjectId;

  @Prop({ required: true, unique: true })
  tokenHash!: string;

  @Prop({ required: true })
  expiresAt!: Date;

  @Prop()
  revokedAt?: Date;

  @Prop() userAgent?: string;
  @Prop() ip?: string;
}

export type SessionDocument = HydratedDocument<Session>;
export const SessionSchema = SchemaFactory.createForClass(Session);

// MongoDB removes sessions automatically once expired.
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
