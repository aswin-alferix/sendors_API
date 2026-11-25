import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { CONTENT_SCHEMA_OPTIONS, newId } from '../common/api-doc';
import { PROVIDERS, type ProviderId } from '../mail/mail.types';

export const EMAIL_STATUSES = ['sent', 'scheduled', 'failed'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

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

  @Prop()
  error?: string;

  createdAt!: Date;
}

export type EmailDocument = HydratedDocument<Email>;
export const EmailSchema = SchemaFactory.createForClass(Email);
EmailSchema.index({ userId: 1, createdAt: -1 });
EmailSchema.index({ userId: 1, status: 1, createdAt: -1 });
