import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { DEFAULT_ROLE, ROLES, type Role } from '../../auth/roles';
import type { HydratedDocument } from 'mongoose';

export type MailboxStatus = 'active' | 'reconnect_required';

/**
 * A linked Microsoft account. It is both a sign-in identity (SSO) and the
 * mailbox Sendora sends from via Microsoft Graph. Identity key is oid + tid.
 */
@Schema({ _id: false })
export class MicrosoftAccount {
  @Prop({ required: true }) oid!: string;
  @Prop({ required: true }) tid!: string;
  @Prop({ required: true, lowercase: true, trim: true }) email!: string;
  @Prop({ default: '' }) displayName!: string;
  @Prop({ type: [String], default: [] }) scopes!: string[];
  @Prop({ type: String, default: 'active' }) status!: MailboxStatus;
  @Prop({ required: true }) connectedAt!: Date;

  // Encrypted with TokenCipherService; never selected by default.
  @Prop({ select: false }) refreshTokenEnc?: string;
  @Prop({ select: false }) accessTokenEnc?: string;
  @Prop({ select: false }) accessTokenExpiresAt?: Date;
}
export const MicrosoftAccountSchema =
  SchemaFactory.createForClass(MicrosoftAccount);

/**
 * Microsoft sign-in identity from MSAL (/auth/msal-login). Sign-in only: no
 * tokens and no mailbox, unlike `microsoft` above. Identity key is oid + tid.
 */
@Schema({ _id: false })
export class SsoIdentity {
  @Prop({ required: true }) oid!: string;
  @Prop({ required: true }) tid!: string;
  @Prop({ required: true }) linkedAt!: Date;
}
export const SsoIdentitySchema = SchemaFactory.createForClass(SsoIdentity);

@Schema({ timestamps: true, collection: 'users' })
export class User {
  @Prop({ required: true, unique: true, lowercase: true, trim: true })
  email!: string;

  @Prop({ required: true, trim: true, maxlength: 120 })
  name!: string;

  /** Access level (RBAC). Only "admin" exists for now; see auth/roles.ts. */
  @Prop({ type: String, enum: ROLES, default: DEFAULT_ROLE })
  role!: Role;

  /** Absent for accounts created through Microsoft SSO only. */
  @Prop({ select: false })
  passwordHash?: string;

  /** Readable flag for "has a password" without loading the hash. */
  @Prop()
  passwordSetAt?: Date;

  @Prop({ type: MicrosoftAccountSchema })
  microsoft?: MicrosoftAccount;

  @Prop({ type: SsoIdentitySchema })
  sso?: SsoIdentity;

  /**
   * "YYYY-MM-DD", entered by the user in Settings → Profile. A plain string,
   * not a Date: a date of birth has no time zone and a Date can shift a day.
   * Personal data: only ever returned to the user themselves.
   */
  @Prop({ type: String, default: null })
  dateOfBirth?: string | null;

  /** Date of joining (work anniversary), "YYYY-MM-DD", entered by the user. */
  @Prop({ type: String, default: null })
  dateOfJoining?: string | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export type UserDocument = HydratedDocument<User>;
export const UserSchema = SchemaFactory.createForClass(User);

UserSchema.index(
  { 'microsoft.oid': 1, 'microsoft.tid': 1 },
  {
    unique: true,
    partialFilterExpression: { 'microsoft.oid': { $exists: true } },
  },
);

UserSchema.index(
  { 'sso.oid': 1, 'sso.tid': 1 },
  { unique: true, partialFilterExpression: { 'sso.oid': { $exists: true } } },
);
