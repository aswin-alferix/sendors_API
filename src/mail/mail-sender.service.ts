import { Injectable } from '@nestjs/common';
import { GraphMailService } from './graph-mail.service';
import {
  TRACKING_TAG,
  type OutgoingEmail,
  type ProviderCredentials,
  type ProviderId,
  type ProviderResult,
} from './mail.types';

function fromHeader(name: string, email: string) {
  return name ? `${name} <${email}>` : email;
}

/** Routes one personalised email to the chosen provider. */
@Injectable()
export class MailSenderService {
  constructor(private readonly graph: GraphMailService) {}

  send(
    provider: ProviderId,
    email: OutgoingEmail,
    creds: ProviderCredentials,
  ): Promise<ProviderResult> {
    switch (provider) {
      case 'graph':
        return this.graph.send(email, creds.graphAccessToken);
      case 'resend':
        return sendViaResend(email, creds.apiKey);
      case 'sendgrid':
        return sendViaSendGrid(email, creds.apiKey);
      case 'ses':
        return Promise.resolve({
          ok: false,
          status: 501,
          error: 'AWS SES sending is not yet implemented in this build.',
        });
    }
  }
}

async function sendViaResend(
  email: OutgoingEmail,
  apiKey?: string,
): Promise<ProviderResult> {
  if (!apiKey) {
    return { ok: false, status: 400, error: 'Resend API key is missing' };
  }
  const payload: Record<string, unknown> = {
    from: fromHeader(email.fromName, email.fromEmail),
    to: email.to,
    subject: email.subject,
    html: email.html,
  };
  if (email.cc?.length) payload.cc = email.cc;
  if (email.bcc?.length) payload.bcc = email.bcc;
  if (email.scheduledAtIso) payload.scheduled_at = email.scheduledAtIso;
  // Tag values allow ASCII letters, numbers, _ and -; our ids are UUIDs.
  if (email.trackingId) {
    payload.tags = [{ name: TRACKING_TAG, value: email.trackingId }];
  }
  if (email.attachments?.length) {
    payload.attachments = email.attachments.map((a) => ({
      filename: a.filename,
      content: a.content.toString('base64'),
      content_type: a.contentType,
      ...(a.contentId ? { content_id: a.contentId } : {}),
    }));
  }

  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await r.json().catch(() => ({}))) as {
      id?: string;
      message?: string;
    };
    if (!r.ok) {
      return {
        ok: false,
        status: r.status,
        error: data.message ?? `Resend rejected the request (HTTP ${r.status})`,
      };
    }
    return { ok: true, status: 200, id: data.id };
  } catch (err) {
    return { ok: false, status: 502, error: networkError(err) };
  }
}

async function sendViaSendGrid(
  email: OutgoingEmail,
  apiKey?: string,
): Promise<ProviderResult> {
  if (!apiKey) {
    return { ok: false, status: 400, error: 'SendGrid API key is missing' };
  }
  const personalizations: Record<string, unknown> = {
    to: email.to.map((e) => ({ email: e })),
  };
  if (email.cc?.length)
    personalizations.cc = email.cc.map((e) => ({ email: e }));
  if (email.bcc?.length) {
    personalizations.bcc = email.bcc.map((e) => ({ email: e }));
  }
  // Echoed back as a top-level key on every Event Webhook event.
  if (email.trackingId) {
    personalizations.custom_args = { [TRACKING_TAG]: email.trackingId };
  }
  if (email.scheduledAtIso) {
    personalizations.send_at = Math.floor(
      new Date(email.scheduledAtIso).getTime() / 1000,
    );
  }

  try {
    const r = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        personalizations: [personalizations],
        from: { email: email.fromEmail, name: email.fromName || undefined },
        subject: email.subject,
        content: [{ type: 'text/html', value: email.html }],
        attachments: email.attachments?.length
          ? email.attachments.map((a) => ({
              content: a.content.toString('base64'),
              filename: a.filename,
              type: a.contentType,
              disposition: a.contentId ? 'inline' : 'attachment',
              ...(a.contentId ? { content_id: a.contentId } : {}),
            }))
          : undefined,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (r.status === 202) {
      // The id later events carry in sg_message_id (before the first ".").
      const id = r.headers.get('x-message-id') ?? undefined;
      return { ok: true, status: 202, id };
    }
    const data = (await r.json().catch(() => ({}))) as {
      errors?: Array<{ message?: string }>;
    };
    return {
      ok: false,
      status: r.status,
      error:
        data.errors?.[0]?.message ??
        `SendGrid rejected the request (HTTP ${r.status})`,
    };
  } catch (err) {
    return { ok: false, status: 502, error: networkError(err) };
  }
}

function networkError(err: unknown) {
  return err instanceof Error ? err.message : 'Network error';
}
