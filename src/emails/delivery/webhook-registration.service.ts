import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation';
import type { KeyProvider } from '../mail-credentials.service';
import { readableError } from './delivery-events';

const RESEND_EVENTS = [
  'email.sent',
  'email.delivered',
  'email.delivery_delayed',
  'email.bounced',
  'email.complained',
  'email.failed',
  'email.suppressed',
];

const SENDGRID_API = 'https://api.sendgrid.com/v3/user/webhooks/event/settings';

export type Registration =
  { ok: true; id: string; secret: string } | { ok: false; error: string };

/**
 * Creates and deletes delivery webhooks in the user's own Resend / SendGrid
 * account, pointing at /api/webhooks/<provider>/<token>.
 * Never logs keys, secrets or response bodies.
 */
@Injectable()
export class WebhookRegistrationService implements OnModuleInit {
  private readonly logger = new Logger(WebhookRegistrationService.name);
  private readonly baseUrl?: string;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.baseUrl = config
      .get('WEBHOOK_BASE_URL', { infer: true })
      ?.replace(/\/+$/, '');
  }

  onModuleInit() {
    if (!this.baseUrl) {
      this.logger.log(
        'WEBHOOK_BASE_URL is not set: delivery webhooks are not registered. Resend emails are checked every 10 minutes instead.',
      );
    }
  }

  get enabled(): boolean {
    return !!this.baseUrl;
  }

  endpoint(provider: KeyProvider, token: string): string {
    return `${this.baseUrl}/api/webhooks/${provider}/${token}`;
  }

  /** `secret` is the whsec_ signing secret (Resend) or public key (SendGrid). */
  register(
    provider: KeyProvider,
    apiKey: string,
    token: string,
  ): Promise<Registration> {
    return provider === 'resend'
      ? this.registerResend(apiKey, token)
      : this.registerSendgrid(apiKey, token);
  }

  /** Best effort: a webhook that's already gone is fine. */
  async unregister(
    provider: KeyProvider,
    apiKey: string,
    id: string,
  ): Promise<void> {
    const url =
      provider === 'resend'
        ? `https://api.resend.com/webhooks/${encodeURIComponent(id)}`
        : `${SENDGRID_API}/${encodeURIComponent(id)}`;
    try {
      const r = await fetch(url, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok && r.status !== 404) {
        this.logger.warn(
          `Could not delete ${provider} webhook ${id} (HTTP ${r.status})`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `Could not delete ${provider} webhook ${id}: ${err instanceof Error ? err.message : 'network error'}`,
      );
    }
  }

  private async registerResend(
    apiKey: string,
    token: string,
  ): Promise<Registration> {
    try {
      const r = await fetch('https://api.resend.com/webhooks', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          endpoint: this.endpoint('resend', token),
          events: RESEND_EVENTS,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await r.json().catch(() => ({}))) as {
        id?: unknown;
        signing_secret?: unknown;
        message?: unknown;
      };
      if (r.status === 401 || r.status === 403) {
        return {
          ok: false,
          error: 'Delivery tracking needs a Resend API key with Full access.',
        };
      }
      if (
        !r.ok ||
        typeof data.id !== 'string' ||
        typeof data.signing_secret !== 'string'
      ) {
        return {
          ok: false,
          error: `Resend didn't accept the delivery webhook: ${readableError(data.message) ?? `HTTP ${r.status}`}`,
        };
      }
      return { ok: true, id: data.id, secret: data.signing_secret };
    } catch {
      return {
        ok: false,
        error:
          "Couldn't reach Resend to turn on delivery tracking. Save the key again to retry.",
      };
    }
  }

  private async registerSendgrid(
    apiKey: string,
    token: string,
  ): Promise<Registration> {
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    };
    const noAccess: Registration = {
      ok: false,
      error:
        'Delivery tracking needs a SendGrid API key with Mail Settings access.',
    };
    let id: string;
    try {
      // 1. Create the Event Webhook with only the events Sendora tracks.
      const r = await fetch(SENDGRID_API, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          enabled: true,
          url: this.endpoint('sendgrid', token),
          friendly_name: 'Sendora',
          processed: true,
          delivered: true,
          deferred: true,
          bounce: true,
          dropped: true,
          spam_report: true,
          open: false,
          click: false,
          unsubscribe: false,
          group_unsubscribe: false,
          group_resubscribe: false,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await r.json().catch(() => ({}))) as {
        id?: unknown;
        errors?: Array<{ message?: unknown }>;
      };
      if (r.status === 401 || r.status === 403) return noAccess;
      if (!r.ok || typeof data.id !== 'string') {
        return {
          ok: false,
          error: `SendGrid didn't accept the delivery webhook: ${readableError(data.errors?.[0]?.message) ?? `HTTP ${r.status}`}`,
        };
      }
      id = data.id;
    } catch {
      return {
        ok: false,
        error:
          "Couldn't reach SendGrid to turn on delivery tracking. Save the key again to retry.",
      };
    }

    // 2. Turn on signing; the response carries the public key.
    try {
      const r = await fetch(
        `${SENDGRID_API}/signed/${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ enabled: true }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      const data = (await r.json().catch(() => ({}))) as {
        public_key?: unknown;
      };
      if (r.ok && typeof data.public_key === 'string' && data.public_key) {
        return { ok: true, id, secret: data.public_key };
      }
      await this.unregister('sendgrid', apiKey, id);
      return r.status === 401 || r.status === 403
        ? noAccess
        : {
            ok: false,
            error: `SendGrid didn't turn on webhook signing (HTTP ${r.status}).`,
          };
    } catch {
      await this.unregister('sendgrid', apiKey, id);
      return {
        ok: false,
        error:
          "Couldn't reach SendGrid to turn on delivery tracking. Save the key again to retry.",
      };
    }
  }
}
