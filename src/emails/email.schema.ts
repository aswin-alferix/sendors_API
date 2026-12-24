import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { CONTENT_SCHEMA_OPTIONS, newId } from '../common/api-doc';
import { PROVIDERS, type ProviderId } from '../mail/mail.types';

/**
 * Delivery states, in the order an email normally moves through them.
 * `sent` only means the provider accepted it; the later states come from
 * provider webhooks or the Resend reconcile job (see delivery/).
 */
export const EMAIL_STATUSES = [
  'scheduled',
  'sent',
  'delayed',
  'delivered',
  'complained',
  'bounced',
  'failed',
] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

/** Per-address result, kept only for emails with 2+ recipients. */
export interface EmailRecipientStatus {
  email: string;
  status: EmailStatus;
  error?: string;
  updatedAt?: Date;
}

/** One entry in an email's delivery timeline. */
export interface EmailEvent {
  /** A status name, or `suppressed`. */
  type: string;
  at: Date;
  recipient?: string;
  detail?: string;
}

/** One row per email handed to a provider (one per recipient in send-separately mode). */
@Schema({
  ...CONTENT_SCHEMA_OPTIONS,
  collection: 'emails',
  timestamps: { createdAt: true, updatedAt: false },
})
export class Email {
  @Prop({ required: true, unique: true, default: newId })
  id!: string;

  @Prop({ required: true })
  userId!: string;

  @Prop({ type: String, required: true, enum: PROVIDERS })
  provider!: ProviderId;

  @Prop()
  providerMessageId?: string;

  @Prop({ type: String, required: true, enum: EMAIL_STATUSES })
  status!: EmailStatus;

  @Prop({ default: '' })
  fromName!: string;

  @Prop({ required: true })
  fromEmail!: string;

  @Prop({ type: [String], required: true })
  to!: string[];

  @Prop({ type: [String], default: undefined })
  cc?: string[];

  @Prop({ type: [String], default: undefined })
  bcc?: string[];

  @Prop({ required: true })
  subject!: string;

  /** First ~200 characters of the plain text. */
  @Prop({ default: '' })
  bodyPreview!: string;

  /** Full HTML as sent. */
  @Prop({ default: '' })
  body!: string;

  @Prop()
  scheduledAt?: Date;

  @Prop()
  sentAt?: Date;

  /** Human-readable reason shown in the UI (bounce message, drop reason...). */
  @Prop()
  error?: string;

  /** Machine-readable failure kind, e.g. 'hard_bounce', 'blocked', 'dropped', 'suppressed', 'quota'. */
  @Prop()
  errorType?: string;

  @Prop()
  statusUpdatedAt?: Date;

  /** One entry per address in to/cc/bcc. Only filled when the email had 2+ recipients. */
  @Prop({
    type: [
      {
        _id: false,
        email: String,
        status: String,
        error: String,
        updatedAt: Date,
      },
    ],
    default: undefined,
  })
  recipients?: EmailRecipientStatus[];

  /** Delivery timeline, oldest first, capped at MAX_EVENTS. */
  @Prop({
    type: [
      { _id: false, type: String, at: Date, recipient: String, detail: String },
    ],
    default: undefined,
  })
  events?: EmailEvent[];

  /** Provider event ids already applied (svix-id / sg_event_id), for de-duplication. */
  @Prop({ type: [String], default: undefined, select: false })
  processedEventIds?: string[];

  /** Bumped on every delivery update; guards concurrent webhook writes. */
  @Prop({ select: false })
  deliveryRev?: number;

  /** Last time the reconcile job checked this email with the provider. */
  @Prop()
  lastSyncedAt?: Date;

  createdAt!: Date;
}

export type EmailDocument = HydratedDocument<Email>;
export const EmailSchema = SchemaFactory.createForClass(Email);
EmailSchema.index({ userId: 1, createdAt: -1 });
EmailSchema.index({ userId: 1, status: 1, createdAt: -1 });
// Webhook lookups by provider message id.
EmailSchema.index({ provider: 1, providerMessageId: 1 });
