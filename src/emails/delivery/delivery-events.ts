import { TRACKING_TAG } from '../../mail/mail.types';
import type { EmailStatus } from '../email.schema';

/** One provider event, reduced to what Sendora stores. */
export interface DeliveryEvent {
  /** Provider event id (svix-id / sg_event_id), or `sync:<last_event>` from the reconcile job. */
  eventId: string;
  /** Timeline entry type: a status name, or `suppressed`. */
  type: string;
  status: EmailStatus;
  at: Date;
  /** The address the event is about, when the provider names exactly one. */
  recipient?: string;
  /** Readable reason (bounce message, drop reason, deferral response). */
  error?: string;
  errorType?: string;
  /** Our Email.id, from the tag / custom arg. */
  emailId?: string;
  providerMessageId?: string;
}

const MAX_ERROR_LENGTH = 300;

/** Collapse whitespace and cap the length of a provider-supplied reason. */
export function readableError(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > MAX_ERROR_LENGTH
    ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…`
    : text;
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v ? v : undefined;

function toDate(value: unknown, fallback: Date): Date {
  const d =
    typeof value === 'number'
      ? new Date(value * 1000)
      : typeof value === 'string'
        ? new Date(value)
        : undefined;
  return d && !Number.isNaN(d.getTime()) ? d : fallback;
}

/** Only accept ids shaped like ours, so a crafted tag can't widen a query. */
const asEmailId = (v: unknown): string | undefined => {
  const s = str(v);
  return s && /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : undefined;
};

// ── Resend ────────────────────────────────────────────────────────────

interface ResendPayload {
  type?: unknown;
  created_at?: unknown;
  data?: {
    email_id?: unknown;
    created_at?: unknown;
    to?: unknown;
    tags?: unknown;
    bounce?: { message?: unknown; type?: unknown; subType?: unknown };
    failed?: { reason?: unknown };
    suppressed?: { message?: unknown; type?: unknown };
  };
}

function resendBounceType(data: NonNullable<ResendPayload['data']>): string {
  const b = data.bounce ?? {};
  if (str(b.subType)?.toLowerCase() === 'suppressed') return 'suppressed';
  const type = str(b.type)?.toLowerCase();
  if (type === 'permanent') return 'hard_bounce';
  if (type === 'transient') return 'soft_bounce';
  return 'bounce';
}

/** Resend tags arrive as { name: value } in webhooks (older payloads used [{ name, value }]). */
function resendTag(tags: unknown, name: string): string | undefined {
  if (Array.isArray(tags)) {
    const hit = (tags as Array<{ name?: unknown; value?: unknown }>).find(
      (t) => t?.name === name,
    );
    return str(hit?.value);
  }
  if (tags && typeof tags === 'object') {
    return str((tags as Record<string, unknown>)[name]);
  }
  return undefined;
}

/**
 * Maps one Resend webhook (a single event) to a DeliveryEvent, or null for
 * event types Sendora doesn't track (opened, clicked...).
 */
export function fromResendEvent(
  body: unknown,
  eventId: string,
  now = new Date(),
): DeliveryEvent | null {
  if (!body || typeof body !== 'object') return null;
  const payload = body as ResendPayload;
  const data = payload.data ?? {};
  const base = {
    eventId,
    at: toDate(payload.created_at ?? data.created_at, now),
    emailId: asEmailId(resendTag(data.tags, TRACKING_TAG)),
    providerMessageId: str(data.email_id),
    // Resend sends one event per recipient now; `to` then names that address.
    recipient:
      Array.isArray(data.to) && data.to.length === 1
        ? str(data.to[0])
        : undefined,
  };

  switch (payload.type) {
    case 'email.sent':
      return { ...base, type: 'sent', status: 'sent' };
    case 'email.delivered':
      return { ...base, type: 'delivered', status: 'delivered' };
    case 'email.delivery_delayed':
      return { ...base, type: 'delayed', status: 'delayed' };
    case 'email.complained':
      return { ...base, type: 'complained', status: 'complained' };
    case 'email.bounced':
      return {
        ...base,
        type: 'bounced',
        status: 'bounced',
        error:
          readableError(data.bounce?.message) ??
          "The recipient's mail server rejected this email.",
        errorType: resendBounceType(data),
      };
    case 'email.failed': {
      const reason = str(data.failed?.reason);
      return {
        ...base,
        type: 'failed',
        status: 'failed',
        error: readableError(reason) ?? 'Resend could not send this email.',
        errorType: reason?.includes('quota') ? 'quota' : 'failed',
      };
    }
    case 'email.suppressed':
      return {
        ...base,
        type: 'suppressed',
        status: 'failed',
        error: 'This address is on your Resend suppression list.',
        errorType: 'suppressed',
      };
    default:
      return null;
  }
}

/**
 * Maps the `last_event` of GET /emails/{id} (reconcile job). Returns the
 * fields of a DeliveryEvent, or null when there's nothing to record yet.
 */
export function fromResendLastEvent(
  lastEvent: unknown,
): Pick<DeliveryEvent, 'type' | 'status' | 'error' | 'errorType'> | null {
  switch (lastEvent) {
    case 'sent':
      return { type: 'sent', status: 'sent' };
    case 'delivered':
    case 'opened':
    case 'clicked':
      return { type: 'delivered', status: 'delivered' };
    case 'delivery_delayed':
      return { type: 'delayed', status: 'delayed' };
    case 'complained':
      return { type: 'complained', status: 'complained' };
    case 'bounced':
      return {
        type: 'bounced',
        status: 'bounced',
        error: "The recipient's mail server rejected this email.",
        errorType: 'bounce',
      };
    case 'failed':
      return {
        type: 'failed',
        status: 'failed',
        error: 'Resend could not send this email.',
        errorType: 'failed',
      };
    case 'suppressed':
      return {
        type: 'suppressed',
        status: 'failed',
        error: 'This address is on your Resend suppression list.',
        errorType: 'suppressed',
      };
    case 'canceled':
      return {
        type: 'failed',
        status: 'failed',
        error: 'The scheduled email was canceled in Resend.',
        errorType: 'canceled',
      };
    default:
      return null;
  }
}

// ── SendGrid ──────────────────────────────────────────────────────────

interface SendgridEvent {
  event?: unknown;
  email?: unknown;
  timestamp?: unknown;
  sg_event_id?: unknown;
  sg_message_id?: unknown;
  reason?: unknown;
  response?: unknown;
  type?: unknown;
  [TRACKING_TAG]?: unknown;
}

/**
 * Maps one entry of a SendGrid Event Webhook batch, or null for event types
 * Sendora doesn't track or entries without an event id.
 */
export function fromSendgridEvent(
  raw: unknown,
  now = new Date(),
): DeliveryEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const ev = raw as SendgridEvent;
  const eventId = str(ev.sg_event_id);
  if (!eventId) return null;
  const base = {
    eventId,
    at: toDate(ev.timestamp, now),
    recipient: str(ev.email),
    emailId: asEmailId(ev[TRACKING_TAG]),
    // sg_message_id = "<X-Message-Id>.<filter...>"
    providerMessageId: str(ev.sg_message_id)?.split('.')[0],
  };

  switch (ev.event) {
    case 'processed':
      return { ...base, type: 'sent', status: 'sent' };
    case 'delivered':
      return { ...base, type: 'delivered', status: 'delivered' };
    case 'deferred':
      return {
        ...base,
        type: 'delayed',
        status: 'delayed',
        error: readableError(ev.response),
        errorType: 'deferred',
      };
    case 'bounce': {
      const blocked = ev.type === 'blocked';
      return {
        ...base,
        type: 'bounced',
        status: 'bounced',
        error:
          readableError(ev.reason) ??
          (blocked
            ? "The recipient's mail server blocked this email."
            : "The recipient's mail server rejected this email."),
        errorType: blocked ? 'blocked' : 'hard_bounce',
      };
    }
    case 'dropped':
      return {
        ...base,
        type: 'failed',
        status: 'failed',
        error: readableError(ev.reason) ?? 'SendGrid dropped this email.',
        errorType: 'dropped',
      };
    case 'spamreport':
      return { ...base, type: 'complained', status: 'complained' };
    default:
      return null;
  }
}
