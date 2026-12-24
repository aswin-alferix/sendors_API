export const PROVIDERS = ['resend', 'sendgrid', 'ses', 'graph'] as const;
export type ProviderId = (typeof PROVIDERS)[number];

/** Resend tag / SendGrid custom arg that carries our Email.id to delivery events. */
export const TRACKING_TAG = 'sendora_email_id';

/**
 * Custom header on Microsoft 365 (Graph) emails. Bounce reports (NDRs) quote
 * the original headers, so this is how a bounce is matched to its email.
 */
export const TRACKING_HEADER = 'x-sendora-email-id';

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
  /**
   * Our Email.id. Sent as a Resend tag / SendGrid custom arg so delivery
   * webhooks can be matched back to the logged email.
   */
  trackingId?: string;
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
