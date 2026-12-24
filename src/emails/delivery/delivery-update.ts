import type {
  Email,
  EmailEvent,
  EmailRecipientStatus,
  EmailStatus,
} from '../email.schema';
import type { DeliveryEvent } from './delivery-events';
import { advance, isFailure, STATUS_RANK, worstOf } from './status';

export const MAX_EVENTS = 30;
export const MAX_PROCESSED_EVENT_IDS = 50;

/** The delivery fields of an Email that an event can change. */
export type DeliveryState = Pick<
  Email,
  | 'status'
  | 'sentAt'
  | 'error'
  | 'errorType'
  | 'recipients'
  | 'events'
  | 'processedEventIds'
  | 'deliveryRev'
>;

export interface DeliveryUpdate {
  $set: Record<string, unknown>;
  $unset?: Record<string, ''>;
}

const sameAddress = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Works out how one event changes an email (pure, so it is unit-tested
 * directly). The caller writes the result with a deliveryRev check.
 *
 *  - Per-recipient row: updated when the event names an address we have a
 *    row for; the email then takes the worst recipient status.
 *  - Otherwise the event applies to the email as a whole.
 *  - Statuses only move forward (see STATUS_RANK); the event still goes
 *    into the timeline either way.
 */
export function computeDeliveryUpdate(
  doc: DeliveryState,
  ev: DeliveryEvent,
  now = new Date(),
): DeliveryUpdate {
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, ''> = {};

  // 1. Recipient row, if the event names one we track.
  let candidate: EmailStatus = ev.status;
  if (doc.recipients?.length) {
    const recipients: EmailRecipientStatus[] = doc.recipients.map((r) => ({
      ...r,
    }));
    const row = ev.recipient
      ? recipients.find((r) => sameAddress(r.email, ev.recipient!))
      : undefined;
    if (row) {
      if (STATUS_RANK[ev.status] > STATUS_RANK[row.status]) {
        row.status = ev.status;
        row.updatedAt = ev.at;
        if (ev.error && (isFailure(ev.status) || ev.status === 'delayed')) {
          row.error = ev.error;
        } else {
          delete row.error;
        }
      }
      $set.recipients = recipients;
      candidate = worstOf(recipients.map((r) => r.status)) ?? ev.status;
    }
  }

  // 2. Email status: forward only.
  const status = advance(doc.status, candidate);
  $set.status = status;
  $set.statusUpdatedAt = now;

  // A scheduled email that reaches any later state has been sent.
  if (doc.status === 'scheduled' && status !== 'scheduled' && !doc.sentAt) {
    $set.sentAt = ev.at;
  }

  // 3. Reason shown in the UI: the event that set a failed/delayed status
  //    supplies it; reaching delivered/complained clears a stale delay reason.
  if (
    status === ev.status &&
    ev.error &&
    (isFailure(status) || status === 'delayed')
  ) {
    $set.error = ev.error;
    if (ev.errorType) $set.errorType = ev.errorType;
    else $unset.errorType = '';
  } else if (
    status !== doc.status &&
    (status === 'delivered' || status === 'complained')
  ) {
    $unset.error = '';
    $unset.errorType = '';
  }

  // 4. Timeline (oldest first, newest MAX_EVENTS kept) and de-duplication ids.
  const entry: EmailEvent = { type: ev.type, at: ev.at };
  if (ev.recipient) entry.recipient = ev.recipient;
  if (ev.error) entry.detail = ev.error;
  $set.events = [...(doc.events ?? []), entry]
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
    .slice(-MAX_EVENTS);
  $set.processedEventIds = [...(doc.processedEventIds ?? []), ev.eventId].slice(
    -MAX_PROCESSED_EVENT_IDS,
  );
  $set.deliveryRev = (doc.deliveryRev ?? 0) + 1;

  return Object.keys($unset).length ? { $set, $unset } : { $set };
}

/** Recipient rows for a new email: only when it went to 2+ addresses. */
export function initialRecipients(
  addresses: string[],
  status: EmailStatus,
  at: Date,
): EmailRecipientStatus[] | undefined {
  const seen = new Set<string>();
  const unique = addresses.filter((a) => {
    const key = a.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (unique.length < 2) return undefined;
  return unique.map((email) => ({ email, status, updatedAt: at }));
}
