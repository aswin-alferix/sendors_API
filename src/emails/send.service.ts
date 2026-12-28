import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  MicrosoftAuthError,
  MicrosoftOAuthService,
} from '../auth/microsoft/microsoft-oauth.service';
import { ContactsService } from '../contacts/contacts.service';
import { newId } from '../common/api-doc';
import { FilesService } from '../files/files.service';
import {
  buildAttachments,
  findFileIds,
  useInlineCids,
} from '../mail/attachments';
import {
  MAILBOX_NOT_CONNECTED,
  MAILBOX_RECONNECT_REQUIRED,
  MAILBOX_TOKEN_EXPIRED,
  MAILBOX_WRONG_ACCOUNT,
} from '../mail/graph-mail.service';
import { MailSenderService } from '../mail/mail-sender.service';
import type { ProviderCredentials, ProviderResult } from '../mail/mail.types';
import {
  appendSignatureIfMissing,
  buildPersonalizationContext,
  substitute,
} from '../mail/substitute';
import { SignaturesService } from '../signatures/signatures.service';
import { initialRecipients } from './delivery/delivery-update';
import type { SendEmailDto } from './dto/email.dto';
import { EmailsService } from './emails.service';
import {
  isKeyProvider,
  MailCredentialsService,
} from './mail-credentials.service';

const MAX_CUSTOM_VARIABLES = 50;

export interface SendOutcome {
  /** HTTP status for the response. */
  status: number;
  body: Record<string, unknown>;
}

interface ContactLite {
  name: string;
  role: string;
  company: string;
  email: string;
}

/**
 * Personalises, sends and logs. Two modes, same as the old Next.js route:
 *  - sendSeparately with 2+ recipients: one email each, 200 / 207 / 502
 *  - otherwise: one email to everyone (name placeholders become "team")
 */
@Injectable()
export class SendService {
  constructor(
    private readonly contacts: ContactsService,
    private readonly signatures: SignaturesService,
    private readonly emails: EmailsService,
    private readonly sender: MailSenderService,
    private readonly microsoft: MicrosoftOAuthService,
    private readonly files: FilesService,
    private readonly credentials: MailCredentialsService,
  ) {}

  /**
   * Sends and logs. If the request is stopped before anything reaches the
   * provider (attachments too big, Microsoft 365 not configured, a missing
   * file...), every recipient is still logged as failed so it shows up in
   * the Sent list, History and the dashboard counts.
   */
  /**
   * `graphToken`: for Microsoft 365, the Mail.Send token the browser got from
   * MSAL (X-Graph-Token header). Without it, a mailbox connected through the
   * server-side flow is used, if there is one.
   */
  async send(
    userId: string,
    dto: SendEmailDto,
    graphToken?: string,
  ): Promise<SendOutcome> {
    const state = { logged: false };
    try {
      return await this.sendInner(userId, dto, state, graphToken);
    } catch (err) {
      if (!state.logged) await this.logRejected(userId, dto, err);
      throw err;
    }
  }

  private async logRejected(
    userId: string,
    dto: SendEmailDto,
    err: unknown,
  ): Promise<void> {
    const error = errorText(err);
    const fromEmail = dto.fromEmail ?? '';
    const groups =
      dto.sendSeparately && dto.to.length > 1
        ? dto.to.map((t) => [t])
        : [dto.to];
    for (const to of groups) {
      const cc = groups.length === 1 && dto.cc?.length ? dto.cc : undefined;
      const bcc = groups.length === 1 && dto.bcc?.length ? dto.bcc : undefined;
      const now = new Date();
      await this.emails.log({
        userId,
        provider: dto.provider,
        status: 'failed',
        statusUpdatedAt: now,
        recipients: initialRecipients(
          [...to, ...(cc ?? []), ...(bcc ?? [])],
          'failed',
          now,
        ),
        fromName: dto.fromName ?? '',
        fromEmail: fromEmail || 'unknown',
        to,
        cc,
        bcc,
        subject: dto.subject || '(no subject)',
        bodyPreview: htmlToPreview(dto.html ?? ''),
        body: dto.html ?? '',
        error,
      });
    }
  }

  /** The user's own Microsoft 365 mailbox, or a clear error saying what to do. */
  private async userMailbox(
    userId: string,
    graphToken?: string,
  ): Promise<{ email: string; accessToken: string }> {
    try {
      return graphToken
        ? await this.microsoft.mailboxFromBrowserToken(userId, graphToken)
        : await this.microsoft.getMailbox(userId);
    } catch (err) {
      if (err instanceof MicrosoftAuthError) {
        if (err.code === 'mailbox_not_connected') {
          throw new ConflictException(MAILBOX_NOT_CONNECTED);
        }
        if (err.code === 'reconnect_required') {
          throw new ConflictException(
            graphToken ? MAILBOX_TOKEN_EXPIRED : MAILBOX_RECONNECT_REQUIRED,
          );
        }
        if (err.code === 'wrong_account') {
          throw new ForbiddenException(MAILBOX_WRONG_ACCOUNT);
        }
        if (err.code === 'not_configured') {
          throw new ServiceUnavailableException(
            'Microsoft 365 sign-in is not configured on the server (AZURE_AD_CLIENT_ID and AZURE_AD_CLIENT_SECRET).',
          );
        }
        throw new BadGatewayException(
          "Couldn't get access to your Microsoft 365 mailbox. Try again, or reconnect it in Settings → Email.",
        );
      }
      throw err;
    }
  }

  private async sendInner(
    userId: string,
    dto: SendEmailDto,
    state: { logged: boolean },
    graphToken?: string,
  ): Promise<SendOutcome> {
    let scheduledAtIso: string | undefined;
    if (dto.scheduledAt) {
      const d = new Date(dto.scheduledAt);
      if (d.getTime() <= Date.now()) {
        throw new BadRequestException('Scheduled time must be in the future');
      }
      scheduledAtIso = d.toISOString();
    }

    let fromEmail = dto.fromEmail;
    let graphAccessToken: string | undefined;
    if (dto.provider === 'graph') {
      if (scheduledAtIso) {
        throw new BadRequestException(
          "Scheduled sending isn't supported with Microsoft 365 yet. Send now instead.",
        );
      }
      // Microsoft 365 sends from the signed-in user's own mailbox, never a shared one.
      const mailbox = await this.userMailbox(userId, graphToken);
      fromEmail = mailbox.email;
      graphAccessToken = mailbox.accessToken;
    }

    const creds: ProviderCredentials = {
      graphAccessToken,
      // The key saved in Settings → Mail, unless the request brings its own.
      apiKey:
        dto.apiKey ||
        (isKeyProvider(dto.provider)
          ? await this.credentials.apiKey(userId, dto.provider)
          : undefined),
      awsAccessKeyId: dto.awsAccessKeyId,
      awsSecretAccessKey: dto.awsSecretAccessKey,
      awsRegion: dto.awsRegion,
    };
    const customVariables = cleanCustomVariables(dto.customVariables);

    // Contacts (case-insensitive) and default signature, once per request.
    const contactsByEmail = new Map<string, ContactLite>();
    const matched = await this.contacts.findByEmails(userId, dto.to);
    for (const c of matched) {
      contactsByEmail.set(c.email.toLowerCase(), {
        name: c.name,
        role: c.role,
        company: c.company,
        email: c.email,
      });
    }
    const signatureHtml = await this.signatures.defaultContent(userId);

    // Attachments + inline images, loaded once and reused for every recipient.
    const attachmentIds = dto.attachmentIds ?? [];
    const withSignature = dto.html + signatureHtml;
    const files = await this.files.getMany(userId, [
      ...attachmentIds,
      ...findFileIds(withSignature),
    ]);
    const { attachments, inlineIds } = buildAttachments(
      dto.provider,
      withSignature,
      attachmentIds,
      files,
    );

    const personalise = (recipients: string[]) => {
      const ctx = buildPersonalizationContext({
        recipientEmails: recipients,
        contactsByEmail,
        senderName: dto.fromName,
        signatureHtml,
        customVariables,
      });
      return {
        subject: substitute(dto.subject, ctx),
        html: appendSignatureIfMissing(
          substitute(dto.html, ctx),
          dto.html,
          signatureHtml,
        ),
      };
    };

    const sendAndLog = async (
      to: string[],
      cc: string[] | undefined,
      bcc: string[] | undefined,
    ): Promise<ProviderResult> => {
      const { subject, html } = personalise(to);
      // Created up front so the provider can carry it as a tag and delivery
      // webhooks can find this log row.
      const logId = newId();
      // From here on every attempt is logged, so a later error isn't logged twice.
      state.logged = true;
      const result = await this.sender
        .send(
          dto.provider,
          {
            fromName: dto.fromName,
            fromEmail,
            to,
            cc,
            bcc,
            subject,
            // History keeps the /api/files URLs so it still renders in the app.
            html: useInlineCids(html, inlineIds),
            scheduledAtIso,
            attachments: attachments.length ? attachments : undefined,
            trackingId: logId,
          },
          creds,
        )
        .catch((err: unknown): ProviderResult => ({
          ok: false,
          status: 502,
          error: errorText(err),
        }));
      const status = result.ok
        ? scheduledAtIso
          ? 'scheduled'
          : 'sent'
        : 'failed';
      const now = new Date();
      await this.emails.log({
        id: logId,
        userId,
        provider: dto.provider,
        providerMessageId: result.id,
        status,
        statusUpdatedAt: now,
        recipients: initialRecipients(
          [...to, ...(cc ?? []), ...(bcc ?? [])],
          status,
          now,
        ),
        fromName: dto.fromName,
        fromEmail,
        to,
        cc: cc?.length ? cc : undefined,
        bcc: bcc?.length ? bcc : undefined,
        subject,
        bodyPreview: htmlToPreview(html),
        body: html,
        scheduledAt: scheduledAtIso ? new Date(scheduledAtIso) : undefined,
        sentAt: result.ok && !scheduledAtIso ? now : undefined,
        error: result.ok ? undefined : result.error,
      });
      return result;
    };

    // ── Send separately: one personalised email per recipient ───────────
    if (dto.sendSeparately && dto.to.length > 1) {
      const failures: Array<{ email: string; error: string }> = [];
      const delivered: string[] = [];
      for (const recipient of dto.to) {
        const result = await sendAndLog([recipient], undefined, undefined);
        if (result.ok) delivered.push(recipient);
        else {
          failures.push({
            email: recipient,
            error: result.error ?? 'Unknown error',
          });
        }
      }
      await this.contacts.recordEmailed(userId, delivered);

      const failed = failures.length;
      return {
        status: failed === 0 ? 200 : failed === dto.to.length ? 502 : 207,
        body: {
          ok: failed === 0,
          sent: delivered.length,
          failed,
          total: dto.to.length,
          failures: failed ? failures : undefined,
        },
      };
    }

    // ── Single send: one email to everyone ──────────────────────────────
    const result = await sendAndLog(dto.to, dto.cc, dto.bcc);
    if (!result.ok) {
      const status = result.status >= 400 ? result.status : 502;
      const message = result.error ?? 'Send failed';
      return {
        status,
        body: { statusCode: status, error: message, message },
      };
    }
    await this.contacts.recordEmailed(userId, dto.to);
    return { status: 200, body: { ok: true, id: result.id } };
  }
}

/** Keep only string values for non-empty keys; cap how many there can be. */
function cleanCustomVariables(
  input: Record<string, unknown> | undefined,
): Record<string, string> | undefined {
  if (!input) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input).slice(
    0,
    MAX_CUSTOM_VARIABLES,
  )) {
    if (typeof value === 'string' && key.trim() && value.trim()) {
      out[key.trim()] = value.trim();
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function errorText(err: unknown): string {
  if (err instanceof HttpException) {
    const res = err.getResponse();
    if (typeof res === 'string') return res;
    const msg = (res as { message?: unknown }).message;
    if (Array.isArray(msg)) return msg.join(', ');
    if (typeof msg === 'string') return msg;
  }
  return err instanceof Error ? err.message : 'Send failed';
}

export function htmlToPreview(html: string, max = 200): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
