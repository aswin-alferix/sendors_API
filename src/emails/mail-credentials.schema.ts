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

  // ── Delivery tracking webhooks (see delivery/webhook-registration.service.ts)
  // The token goes in the webhook URL and tells us whose secret to verify with.

  @Prop()
  resendWebhookId?: string;

  /** Resend signing secret (whsec_...), encrypted with TokenCipherService. */
  @Prop()
  resendWebhookSecretEnc?: string;

  @Prop()
  resendWebhookToken?: string;

  @Prop()
  sendgridWebhookId?: string;

  /** SendGrid's public key for signed events (not a secret). */
  @Prop()
  sendgridWebhookPublicKey?: string;

  @Prop()
  sendgridWebhookToken?: string;

  /** Why the last webhook registration failed, shown in Settings → Mail. */
  @Prop()
  resendTrackingError?: string;

  @Prop()
  sendgridTrackingError?: string;
}

export const MailCredentialsSchema =
  SchemaFactory.createForClass(MailCredentials);
MailCredentialsSchema.index(
  { resendWebhookToken: 1 },
  { unique: true, sparse: true },
);
MailCredentialsSchema.index(
  { sendgridWebhookToken: 1 },
  { unique: true, sparse: true },
);
