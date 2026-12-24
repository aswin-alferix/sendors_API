import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';
import {
  TRACKING_HEADER,
  type OutgoingEmail,
  type ProviderResult,
} from './mail.types';

const TOKEN_TIMEOUT_MS = 10_000;
const SEND_TIMEOUT_MS = 15_000;
const SEND_ATTEMPTS = 3;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export interface GraphConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  senderAddress: string;
}

export const GRAPH_NOT_CONFIGURED =
  'Microsoft 365 is not configured on the server. Set AZURE_AD_TENANT_ID, MAIL_APP_CLIENT_ID (or AZURE_AD_CLIENT_ID), AZURE_AD_CLIENT_SECRET and MAIL_SENDER_ADDRESS in sendors_API/.env, then restart the API.';

/**
 * Microsoft Graph mail, app-only (client credentials). Sends as one shared
 * mailbox via POST /users/{MAIL_SENDER_ADDRESS}/sendMail. The app needs the
 * Graph *Application* permission Mail.Send with admin consent.
 *
 * This is separate from MicrosoftOAuthService, which handles *delegated*
 * sign-in and per-user mailbox linking.
 */
@Injectable()
export class GraphMailService {
  private readonly logger = new Logger(GraphMailService.name);
  private readonly cfg: GraphConfig | null;
  private cachedToken: { value: string; expiresAt: number } | null = null;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const tenantId = config.get('AZURE_AD_TENANT_ID', { infer: true });
    // Separate mail app from the login app so they don't interfere.
    const clientId =
      config.get('MAIL_APP_CLIENT_ID', { infer: true }) ||
      config.get('AZURE_AD_CLIENT_ID', { infer: true });
    const clientSecret = config.get('AZURE_AD_CLIENT_SECRET', { infer: true });
    const senderAddress = config.get('MAIL_SENDER_ADDRESS', { infer: true });
    this.cfg =
      tenantId && clientId && clientSecret && senderAddress
        ? { tenantId, clientId, clientSecret, senderAddress }
        : null;
  }

  get config(): GraphConfig | null {
    return this.cfg;
  }

  async getToken(): Promise<string> {
    const cfg = this.cfg;
    if (!cfg) throw new Error(GRAPH_NOT_CONFIGURED);
    if (this.cachedToken && this.cachedToken.expiresAt > Date.now()) {
      return this.cachedToken.value;
    }
    const res = await fetch(
      `https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          scope: 'https://graph.microsoft.com/.default',
        }),
        signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!res.ok || !data.access_token) {
      const detail =
        data.error_description?.split('\r\n')[0] ??
        data.error ??
        `HTTP ${res.status}`;
      throw new Error(`Microsoft token request failed: ${detail}`);
    }
    this.cachedToken = {
      value: data.access_token,
      // Refresh a minute early.
      expiresAt: Date.now() + ((data.expires_in ?? 3600) - 60) * 1000,
    };
    return data.access_token;
  }

  /** Send one email. Retries throttling and transient errors with backoff. */
  async send(email: OutgoingEmail): Promise<ProviderResult> {
    const cfg = this.cfg;
    if (!cfg) return { ok: false, status: 503, error: GRAPH_NOT_CONFIGURED };

    const to = cleanList(email.to);
    if (!to.length) {
      return {
        ok: false,
        status: 400,
        error: 'At least one recipient is required',
      };
    }
    const toSet = new Set(to.map((e) => e.toLowerCase()));
    const cc = cleanList(email.cc, toSet);
    const bcc = cleanList(
      email.bcc,
      new Set([...toSet, ...cc.map((e) => e.toLowerCase())]),
    );

    const message: Record<string, unknown> = {
      subject: email.subject,
      body: { contentType: 'HTML', content: email.html },
      from: {
        emailAddress: {
          name: email.fromName || undefined,
          address: cfg.senderAddress,
        },
      },
      toRecipients: recipients(to),
    };
    if (cc.length) message.ccRecipients = recipients(cc);
    if (bcc.length) message.bccRecipients = recipients(bcc);
    // Custom "x-" headers can only be set when the message is created.
    if (email.trackingId) {
      message.internetMessageHeaders = [
        { name: TRACKING_HEADER, value: email.trackingId },
      ];
    }
    if (email.attachments?.length) {
      message.attachments = email.attachments.map((a) => ({
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: a.filename,
        contentType: a.contentType,
        contentBytes: a.content.toString('base64'),
        isInline: !!a.contentId,
        ...(a.contentId ? { contentId: a.contentId } : {}),
      }));
    }

    let token: string;
    try {
      token = await this.getToken();
    } catch (err) {
      return { ok: false, status: 502, error: errorMessage(err) };
    }

    const url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(cfg.senderAddress)}/sendMail`;
    for (let attempt = 1; attempt <= SEND_ATTEMPTS; attempt++) {
      const isLast = attempt === SEND_ATTEMPTS;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ message, saveToSentItems: true }),
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        // 202 Accepted with an empty body on success.
        if (res.ok) return { ok: true, status: 202 };

        const data = (await res.json().catch(() => ({}))) as {
          error?: { code?: string; message?: string };
        };
        const error = data.error?.message
          ? `${data.error.code ? `${data.error.code}: ` : ''}${data.error.message}`
          : `Microsoft Graph rejected the request (HTTP ${res.status})`;
        if (isLast || !RETRYABLE_STATUS.has(res.status)) {
          return { ok: false, status: res.status, error };
        }
        this.logger.warn(
          `send attempt ${attempt}/${SEND_ATTEMPTS} failed (${res.status}), retrying`,
        );
      } catch (err) {
        if (isLast) return { ok: false, status: 502, error: errorMessage(err) };
        this.logger.warn(
          `send attempt ${attempt}/${SEND_ATTEMPTS} failed (network), retrying`,
        );
      }
      await sleep(2 ** attempt * 1000);
    }
    return { ok: false, status: 502, error: 'Send failed' };
  }
}

function recipients(list: string[]) {
  return list.map((address) => ({ emailAddress: { address } }));
}

/** Trim, drop blanks and de-duplicate (case-insensitive), keeping first spelling. */
function cleanList(
  list: string[] | undefined,
  exclude: Set<string> = new Set(),
): string[] {
  const seen = new Set(exclude);
  const out: string[] = [];
  for (const raw of list ?? []) {
    const e = raw?.trim();
    if (!e || seen.has(e.toLowerCase())) continue;
    seen.add(e.toLowerCase());
    out.push(e);
  }
  return out;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Network error';
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
