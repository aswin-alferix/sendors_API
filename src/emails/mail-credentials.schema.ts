import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { CONTENT_SCHEMA_OPTIONS } from '../common/api-doc';

/** Each user's Resend / SendGrid API keys, encrypted with TokenCipherService. */
@Schema({
  ...CONTENT_SCHEMA_OPTIONS,
  collection: 'mail_credentials',
  timestamps: true,
})
export class MailCredentials {
  @Prop({ required: true, unique: true })
  userId!: string;

  @Prop()
  resendApiKeyEnc?: string;

  /** Last 4 characters, to show which key is saved. */
  @Prop()
  resendApiKeyHint?: string;

  @Prop()
  sendgridApiKeyEnc?: string;

  @Prop()
  sendgridApiKeyHint?: string;
}

export const MailCredentialsSchema =
  SchemaFactory.createForClass(MailCredentials);
