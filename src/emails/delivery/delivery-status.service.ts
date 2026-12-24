import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Email } from '../email.schema';
import type { KeyProvider } from '../mail-credentials.service';
import type { DeliveryEvent } from './delivery-events';
import { computeDeliveryUpdate, type DeliveryState } from './delivery-update';

export type ApplyResult = 'applied' | 'duplicate' | 'unknown_email';

const MAX_ATTEMPTS = 5;
const RECONCILE_WINDOW_MS = 72 * 60 * 60 * 1000;
/** How far back a Graph bounce without our header may be matched by address. */
const GRAPH_MATCH_WINDOW_MS = 72 * 60 * 60 * 1000;
const RECONCILE_INTERVAL_MS = 10 * 60 * 1000;

type StoredEmail = DeliveryState & {
  _id: unknown;
  id: string;
  userId: string;
  providerMessageId?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
};

const SELECT_HIDDEN = '+processedEventIds +deliveryRev';

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function isRecipientOf(doc: StoredEmail, address: string): boolean {
  const a = address.trim().toLowerCase();
  return [...(doc.to ?? []), ...(doc.cc ?? []), ...(doc.bcc ?? [])].some(
    (r) => r.trim().toLowerCase() === a,
  );
}

/** Applies provider delivery events to the emails collection. */
@Injectable()
export class DeliveryStatusService {
  private readonly logger = new Logger(DeliveryStatusService.name);

  constructor(@InjectModel(Email.name) private readonly emails: Model<Email>) {}

  /**
   * Read → compute → write guarded by deliveryRev, retried when another
   * event for the same email was written in between. Lookups are always
   * scoped to the webhook owner's userId.
   */
  async apply(
    userId: string,
    provider: KeyProvider,
    ev: DeliveryEvent,
  ): Promise<ApplyResult> {
    return this.applyWith(() => this.find(userId, provider, ev), ev, provider);
  }

  /**
   * Microsoft 365 bounce reports. The shared mailbox serves every user, so
   * the email is found by our id (from the x-sendora-email-id header the
   * report quotes) or, when a report doesn't quote it, by the bounced
   * address if exactly one recent Graph email went to it. Either way the
   * reported address must be one of that email's recipients, so a forged
   * report can't touch emails sent to someone else.
   */
  async applyGraph(ev: DeliveryEvent): Promise<ApplyResult> {
    return this.applyWith(() => this.findGraph(ev), ev, 'graph');
  }

  private async applyWith(
    find: () => Promise<StoredEmail | null>,
    ev: DeliveryEvent,
    provider: string,
  ): Promise<ApplyResult> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const doc = await find();
      if (!doc) return 'unknown_email';
      if (doc.processedEventIds?.includes(ev.eventId)) return 'duplicate';

      const update = computeDeliveryUpdate(doc, ev);
      const res = await this.emails
        .updateOne(
          { _id: doc._id, deliveryRev: doc.deliveryRev ?? null },
          update,
        )
        .exec();
      if (res.matchedCount === 1) return 'applied';
    }
    this.logger.warn(
      `Gave up applying ${provider} event ${ev.eventId} after ${MAX_ATTEMPTS} conflicting writes`,
    );
    // 503 makes the provider retry later.
    throw new ServiceUnavailableException();
  }

  private async findGraph(ev: DeliveryEvent): Promise<StoredEmail | null> {
    if (ev.emailId) {
      const doc = await this.emails
        .findOne({ provider: 'graph', id: ev.emailId })
        .select(SELECT_HIDDEN)
        .lean<StoredEmail>()
        .exec();
      if (!doc) return null;
      return !ev.recipient || isRecipientOf(doc, ev.recipient) ? doc : null;
    }
    if (!ev.recipient) return null;

    const address = new RegExp(
      `^\\s*${escapeRegExp(ev.recipient.trim())}\\s*$`,
      'i',
    );
    const candidates = await this.emails
      .find({
        provider: 'graph',
        createdAt: {
          $gte: new Date(ev.at.getTime() - GRAPH_MATCH_WINDOW_MS),
          $lte: ev.at,
        },
        status: { $nin: ['scheduled', 'failed'] },
        $or: [{ to: address }, { cc: address }, { bcc: address }],
      })
      .select(SELECT_HIDDEN)
      .limit(2)
      .lean<StoredEmail[]>()
      .exec();
    // Ambiguous (two emails to the same address in the window): leave both alone.
    return candidates.length === 1 ? candidates[0] : null;
  }

  private async find(
    userId: string,
    provider: KeyProvider,
    ev: DeliveryEvent,
  ): Promise<StoredEmail | null> {
    const select = SELECT_HIDDEN;
    if (ev.emailId) {
      const byTag = await this.emails
        .findOne({ userId, provider, id: ev.emailId })
        .select(select)
        .lean<StoredEmail>()
        .exec();
      if (byTag) return byTag;
    }
    if (ev.providerMessageId) {
      return this.emails
        .findOne({ userId, provider, providerMessageId: ev.providerMessageId })
        .select(select)
        .lean<StoredEmail>()
        .exec();
    }
    return null;
  }

  /**
   * Resend emails the reconcile job should check: still sent/delayed (or
   * scheduled and past due), under 72 hours old, not checked in 10 minutes.
   */
  async reconcileBatch(now: Date, limit: number) {
    return this.emails
      .find({
        provider: 'resend',
        providerMessageId: { $exists: true, $ne: null },
        createdAt: { $gt: new Date(now.getTime() - RECONCILE_WINDOW_MS) },
        $and: [
          {
            $or: [
              { status: { $in: ['sent', 'delayed'] } },
              { status: 'scheduled', scheduledAt: { $lt: now } },
            ],
          },
          {
            $or: [
              { lastSyncedAt: { $exists: false } },
              {
                lastSyncedAt: {
                  $lt: new Date(now.getTime() - RECONCILE_INTERVAL_MS),
                },
              },
            ],
          },
        ],
      })
      .select('id userId status providerMessageId')
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean<
        Array<
          Pick<StoredEmail, 'id' | 'userId' | 'status' | 'providerMessageId'>
        >
      >()
      .exec();
  }

  async markSynced(userId: string, id: string, at: Date): Promise<void> {
    await this.emails
      .updateOne({ userId, id }, { $set: { lastSyncedAt: at } })
      .exec();
  }
}
