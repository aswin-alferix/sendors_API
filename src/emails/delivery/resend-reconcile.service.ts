import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation';
import { NodeEnv } from '../../config/env.validation';
import { MailCredentialsService } from '../mail-credentials.service';
import { fromResendLastEvent } from './delivery-events';
import { DeliveryStatusService } from './delivery-status.service';
import { STATUS_RANK } from './status';

const INTERVAL_MS = 10 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 60 * 1000;
const BATCH_SIZE = 100;
/** Resend allows a few requests per second per account; stay under it. */
const REQUEST_GAP_MS = 600;

type Lookup =
  | { kind: 'ok'; lastEvent: string }
  | { kind: 'rate_limited' }
  | { kind: 'error' };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Safety net for missed webhooks, and the only source of delivery results
 * when WEBHOOK_BASE_URL isn't set (local dev). Resend only: SendGrid has no
 * per-message lookup on its free plans.
 *
 * Runs in-process every 10 minutes. If the API ever runs as more than one
 * instance, guard run() with a lock document in Mongo.
 */
@Injectable()
export class ResendReconcileService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ResendReconcileService.name);
  private timers: NodeJS.Timeout[] = [];
  private running = false;

  constructor(
    private readonly delivery: DeliveryStatusService,
    private readonly credentials: MailCredentialsService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  onModuleInit() {
    if (this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Test) return;
    const first = setTimeout(() => void this.run(), FIRST_RUN_DELAY_MS);
    const every = setInterval(() => void this.run(), INTERVAL_MS);
    first.unref();
    every.unref();
    this.timers = [first, every];
  }

  onModuleDestroy() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /** One pass over up to BATCH_SIZE emails. Never throws. */
  async run(now = new Date()): Promise<{ checked: number; updated: number }> {
    if (this.running) return { checked: 0, updated: 0 };
    this.running = true;
    let checked = 0;
    let updated = 0;
    try {
      const batch = await this.delivery.reconcileBatch(now, BATCH_SIZE);
      const keys = new Map<string, string | undefined>();
      for (const email of batch) {
        if (!keys.has(email.userId)) {
          keys.set(
            email.userId,
            await this.credentials.apiKey(email.userId, 'resend'),
          );
        }
        const apiKey = keys.get(email.userId);
        if (!apiKey || !email.providerMessageId) {
          await this.delivery.markSynced(email.userId, email.id, now);
          continue;
        }

        if (checked > 0) await sleep(REQUEST_GAP_MS);
        checked++;
        const lookup = await this.lookup(apiKey, email.providerMessageId);
        if (lookup.kind === 'rate_limited') break;
        if (lookup.kind === 'ok') {
          const mapped = fromResendLastEvent(lookup.lastEvent);
          // Only record something new; webhooks may already have done it.
          if (
            mapped &&
            STATUS_RANK[mapped.status] > STATUS_RANK[email.status]
          ) {
            const result = await this.delivery.apply(email.userId, 'resend', {
              ...mapped,
              eventId: `sync:${lookup.lastEvent}`,
              at: new Date(),
              emailId: email.id,
            });
            if (result === 'applied') updated++;
          }
        }
        await this.delivery.markSynced(email.userId, email.id, new Date());
      }
      if (checked) {
        this.logger.log(
          `Reconciled Resend emails: ${checked} checked, ${updated} updated`,
        );
      }
    } catch (err) {
      this.logger.error(
        `Resend reconcile failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.running = false;
    }
    return { checked, updated };
  }

  /** Resend's last_event for one email, or why it couldn't be read. */
  private async lookup(apiKey: string, messageId: string): Promise<Lookup> {
    try {
      const r = await fetch(
        `https://api.resend.com/emails/${encodeURIComponent(messageId)}`,
        {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (r.status === 429) return { kind: 'rate_limited' };
      if (!r.ok) return { kind: 'error' };
      const data = (await r.json().catch(() => ({}))) as {
        last_event?: unknown;
      };
      return typeof data.last_event === 'string'
        ? { kind: 'ok', lastEvent: data.last_event }
        : { kind: 'error' };
    } catch {
      return { kind: 'error' };
    }
  }
}
