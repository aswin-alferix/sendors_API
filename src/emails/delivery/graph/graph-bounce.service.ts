import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  NodeEnv,
  type EnvironmentVariables,
} from '../../../config/env.validation';
import { GraphMailService } from '../../../mail/graph-mail.service';
import { DeliveryStatusService } from '../delivery-status.service';
import { DeliveryCursor } from './delivery-cursor.schema';
import { parseDsn } from './dsn-parser';
import {
  eventsFromReport,
  isBounceCandidate,
  MESSAGE_CLASS_PROP,
  type InboxMessage,
} from './graph-ndr';

const CURSOR_KEY = 'graph-ndr';
const INTERVAL_MS = 2 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 30 * 1000;
/** On first run, look this far back. */
const INITIAL_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 50;
const MAX_PAGES_PER_RUN = 5;
const MAX_SEEN_IDS = 500;
/** Reports quote the original message; skip anything absurdly large. */
const MAX_REPORT_BYTES = 15 * 1024 * 1024;
/** After a permission error, wait this long before trying again. */
const PERMISSION_BACKOFF_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;

const GRAPH = 'https://graph.microsoft.com/v1.0';

export interface GraphBounceRun {
  checked: number;
  reports: number;
  applied: number;
}

class StopRun extends Error {}

/**
 * Microsoft 365 bounce tracking. Graph's sendMail gives no message id and
 * no delivery events; bounces arrive as delivery reports (NDRs) in the
 * shared mailbox's Inbox. Every 2 minutes this reads new Inbox mail,
 * downloads the ones that look like reports, and applies what they say.
 *
 * Needs the Graph *Application* permission Mail.Read, ideally limited to
 * MAIL_SENDER_ADDRESS (Application Access Policy / RBAC for Applications).
 * Without it, it logs one warning and retries hourly. Reports are only
 * read, never moved or marked read.
 *
 * Single-instance: if the API is scaled out, guard run() with a lock.
 */
@Injectable()
export class GraphBounceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GraphBounceService.name);
  private timers: NodeJS.Timeout[] = [];
  private running = false;
  private pausedUntil = 0;
  private warnedPermission = false;

  constructor(
    private readonly graph: GraphMailService,
    private readonly delivery: DeliveryStatusService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    @InjectModel(DeliveryCursor.name)
    private readonly cursors: Model<DeliveryCursor>,
  ) {}

  get enabled(): boolean {
    return (
      !!this.graph.config &&
      this.config.get('GRAPH_BOUNCE_TRACKING', { infer: true }) !== 'false'
    );
  }

  onModuleInit() {
    if (this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Test) return;
    if (!this.enabled) return;
    const first = setTimeout(() => void this.run(), FIRST_RUN_DELAY_MS);
    const every = setInterval(() => void this.run(), INTERVAL_MS);
    first.unref();
    every.unref();
    this.timers = [first, every];
    this.logger.log(
      `Watching ${this.graph.config!.senderAddress} for bounce reports every ${INTERVAL_MS / 60_000} minutes`,
    );
  }

  onModuleDestroy() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /** One pass over new Inbox mail. Never throws. */
  async run(now = new Date()): Promise<GraphBounceRun> {
    const result: GraphBounceRun = { checked: 0, reports: 0, applied: 0 };
    const cfg = this.graph.config;
    if (!cfg || this.running || now.getTime() < this.pausedUntil) {
      return result;
    }
    this.running = true;

    const cursor = (await this.cursors
      .findOne({ key: CURSOR_KEY })
      .lean()
      .exec()) ?? {
      since: new Date(now.getTime() - INITIAL_LOOKBACK_MS),
      seenIds: [] as string[],
    };
    let since = new Date(cursor.since);
    const seen = [...cursor.seenIds];

    try {
      const token = await this.graph.getToken();
      const mailbox = encodeURIComponent(cfg.senderAddress);
      let url: string | undefined =
        `${GRAPH}/users/${mailbox}/mailFolders/inbox/messages` +
        `?$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}` +
        `&$orderby=receivedDateTime%20asc&$top=${PAGE_SIZE}` +
        `&$select=id,subject,receivedDateTime,from` +
        `&$expand=${encodeURIComponent(`singleValueExtendedProperties($filter=id eq '${MESSAGE_CLASS_PROP}')`)}`;

      for (let page = 0; url && page < MAX_PAGES_PER_RUN; page++) {
        const data: { value?: InboxMessage[]; '@odata.nextLink'?: string } =
          await this.getJson(url, token, now);
        for (const msg of data.value ?? []) {
          if (!msg.id || seen.includes(msg.id)) continue;
          result.checked++;
          if (isBounceCandidate(msg)) {
            result.reports++;
            result.applied += await this.handleReport(msg, mailbox, token);
          }
          // Only advance past a message once it has been handled.
          seen.push(msg.id);
          const received = msg.receivedDateTime
            ? new Date(msg.receivedDateTime)
            : undefined;
          if (received && received > since) since = received;
        }
        url = data['@odata.nextLink'];
      }
      if (result.reports) {
        this.logger.log(
          `Bounce reports: ${result.reports} read, ${result.applied} applied`,
        );
      }
    } catch (err) {
      if (!(err instanceof StopRun)) {
        this.logger.error(
          `Bounce check failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } finally {
      await this.cursors
        .updateOne(
          { key: CURSOR_KEY },
          { $set: { since, seenIds: seen.slice(-MAX_SEEN_IDS) } },
          { upsert: true },
        )
        .exec()
        .catch(() => undefined);
      this.running = false;
    }
    return result;
  }

  /** Downloads one report and applies its events; returns how many applied. */
  private async handleReport(
    msg: InboxMessage,
    mailbox: string,
    token: string,
  ): Promise<number> {
    const r = await fetch(
      `${GRAPH}/users/${mailbox}/messages/${encodeURIComponent(msg.id)}/$value`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (!r.ok) {
      // A report we can't read now is retried on the next run.
      throw new Error(`Could not download a bounce report (HTTP ${r.status})`);
    }
    if (Number(r.headers.get('content-length') ?? 0) > MAX_REPORT_BYTES) {
      return 0;
    }
    const mime = await r.text();
    if (mime.length > MAX_REPORT_BYTES) return 0;

    let applied = 0;
    for (const ev of eventsFromReport(parseDsn(mime), msg)) {
      const outcome = await this.delivery.applyGraph(ev);
      if (outcome === 'applied') applied++;
      this.logger.debug(`graph ${ev.type} ${ev.eventId}: ${outcome}`);
    }
    return applied;
  }

  private async getJson<T>(url: string, token: string, now: Date): Promise<T> {
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (r.status === 401 || r.status === 403) {
      this.pausedUntil = now.getTime() + PERMISSION_BACKOFF_MS;
      if (!this.warnedPermission) {
        this.warnedPermission = true;
        this.logger.warn(
          `Bounce tracking can't read ${this.graph.config?.senderAddress}: the Azure app needs the Microsoft Graph Application permission Mail.Read (admin consent). Retrying hourly.`,
        );
      }
      throw new StopRun();
    }
    if (r.status === 429) {
      const wait = Number(r.headers.get('retry-after') ?? 60);
      this.pausedUntil =
        now.getTime() + (Number.isFinite(wait) ? wait : 60) * 1000;
      throw new StopRun();
    }
    if (!r.ok) throw new Error(`Graph mailbox read failed (HTTP ${r.status})`);
    this.warnedPermission = false;
    return (await r.json()) as T;
  }
}
