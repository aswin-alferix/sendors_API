export const PROVIDERS = ['resend', 'sendgrid', 'ses', 'graph'] as const;
export type ProviderId = (typeof PROVIDERS)[number];

export interface MailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
  /** Set for images shown in the body via <img src="cid:...">. */
  contentId?: string;
}

/** One already-personalised email, ready for a provider. */
export interface OutgoingEmail {
  fromName: string;
  fromEmail: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html: string;
  scheduledAtIso?: string;
  attachments?: MailAttachment[];
}

export interface ProviderResult {
  ok: boolean;
  /** HTTP-like status describing the outcome. */
  status: number;
  /** Provider message id, when the provider returns one. */
  id?: string;
  error?: string;
}

/** Credentials the browser supplies for Resend/SendGrid/SES (Graph uses server env). */
export interface ProviderCredentials {
  apiKey?: string;
  awsAccessKeyId?: string;
  awsSecretAccessKey?: string;
  awsRegion?: string;
}
