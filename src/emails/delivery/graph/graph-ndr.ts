import { readableError, type DeliveryEvent } from '../delivery-events';
import type { DsnRecipient, ParsedDsn } from './dsn-parser';

/** Exchange stores the message class in MAPI property PidTagMessageClass. */
export const MESSAGE_CLASS_PROP = 'String 0x001A';

/** One message as listed from the shared mailbox's Inbox. */
export interface InboxMessage {
  id: string;
  subject?: string;
  receivedDateTime?: string;
  from?: { emailAddress?: { address?: string } };
  singleValueExtendedProperties?: Array<{ id?: string; value?: string }>;
}

export function messageClass(msg: InboxMessage): string | undefined {
  return msg.singleValueExtendedProperties?.find(
    (p) => p.id?.toLowerCase() === MESSAGE_CLASS_PROP.toLowerCase(),
  )?.value;
}

const BOUNCE_SUBJECT =
  /undeliver|delivery (status notification|has failed|failure)|failure notice|returned mail|mail delivery (failed|subsystem)/i;

/**
 * Worth downloading? Exchange files delivery reports under REPORT.* classes
 * (NDR, DelayedDSN, DR). Bounces it doesn't convert look like ordinary mail
 * from mailer-daemon/postmaster. Nothing is applied unless the report then
 * proves which email it is about.
 */
export function isBounceCandidate(msg: InboxMessage): boolean {
  const cls = messageClass(msg);
  if (cls?.toUpperCase().startsWith('REPORT.')) {
    return /\.(NDR|DelayedDSN|DR)$/i.test(cls);
  }
  const local = msg.from?.emailAddress?.address?.split('@')[0]?.toLowerCase();
  if (
    local &&
    (local === 'mailer-daemon' ||
      local === 'postmaster' ||
      local.startsWith('microsoftexchange'))
  ) {
    return true;
  }
  return BOUNCE_SUBJECT.test(msg.subject ?? '');
}

function failureKind(status: string | undefined): string {
  if (status?.startsWith('5.7.')) return 'blocked';
  if (status?.startsWith('4.')) return 'expired';
  return 'hard_bounce';
}

function recipientEvent(
  r: DsnRecipient,
  base: Pick<DeliveryEvent, 'at' | 'emailId'>,
  messageId: string,
): DeliveryEvent | null {
  const common = {
    ...base,
    eventId: `graph:${messageId}:${r.recipient.toLowerCase()}`,
    recipient: r.recipient,
  };
  const reason = readableError(
    r.diagnostic ?? (r.status ? `Status ${r.status}` : undefined),
  );
  switch (r.action) {
    case 'failed':
      return {
        ...common,
        type: 'bounced',
        status: 'bounced',
        error: reason ?? "The recipient's mail server rejected this email.",
        errorType: failureKind(r.status),
      };
    case 'delayed':
      return {
        ...common,
        type: 'delayed',
        status: 'delayed',
        error: reason,
        errorType: 'deferred',
      };
    case 'delivered':
      return { ...common, type: 'delivered', status: 'delivered' };
    default:
      // relayed / expanded: no final answer yet.
      return null;
  }
}

/**
 * Turns one parsed delivery report into events. Reports without a
 * delivery-status part only count when they quote our tracking header.
 */
export function eventsFromReport(
  dsn: ParsedDsn,
  msg: InboxMessage,
  now = new Date(),
): DeliveryEvent[] {
  const received = msg.receivedDateTime ? new Date(msg.receivedDateTime) : now;
  const base = {
    at: Number.isNaN(received.getTime()) ? now : received,
    emailId: dsn.emailId,
  };

  if (dsn.recipients.length) {
    return dsn.recipients
      .map((r) => recipientEvent(r, base, msg.id))
      .filter((e): e is DeliveryEvent => e !== null);
  }
  if (!dsn.emailId) return [];

  const cls = messageClass(msg)?.toUpperCase() ?? '';
  const eventId = `graph:${msg.id}:*`;
  if (cls.endsWith('.DELAYEDDSN')) {
    return [{ ...base, eventId, type: 'delayed', status: 'delayed' }];
  }
  if (cls.endsWith('.DR')) {
    return [{ ...base, eventId, type: 'delivered', status: 'delivered' }];
  }
  return [
    {
      ...base,
      eventId,
      type: 'bounced',
      status: 'bounced',
      error: "The recipient's mail server rejected this email.",
      errorType: 'bounce',
    },
  ];
}
