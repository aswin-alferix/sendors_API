import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ContactsService } from '../contacts/contacts.service';
import { FilesService } from '../files/files.service';
import {
  buildAttachments,
  findFileIds,
  useInlineCids,
} from '../mail/attachments';
import {
  GRAPH_NOT_CONFIGURED,
  GraphMailService,
} from '../mail/graph-mail.service';
import { MailSenderService } from '../mail/mail-sender.service';
import type { ProviderCredentials, ProviderResult } from '../mail/mail.types';
import {
  appendSignatureIfMissing,
  buildPersonalizationContext,
  substitute,
} from '../mail/substitute';
import { SignaturesService } from '../signatures/signatures.service';
import type { SendEmailDto } from './dto/email.dto';
import { EmailsService } from './emails.service';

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
    private readonly graph: GraphMailService,
    private readonly files: FilesService,
  ) {}

  async send(userId: string, dto: SendEmailDto): Promise<SendOutcome> {
    let scheduledAtIso: string | undefined;
    if (dto.scheduledAt) {
      const d = new Date(dto.scheduledAt);
      if (d.getTime() <= Date.now()) {
        throw new BadRequestException('Scheduled time must be in the future');
      }
      scheduledAtIso = d.toISOString();
    }

    let fromEmail = dto.fromEmail;
    if (dto.provider === 'graph') {
      const cfg = this.graph.config;
      if (!cfg) throw new ServiceUnavailableException(GRAPH_NOT_CONFIGURED);
      if (scheduledAtIso) {
        throw new BadRequestException(
          "Scheduled sending isn't supported with Microsoft 365 yet. Send now instead.",
        );
      }
      // Graph always sends from the configured mailbox.
      fromEmail = cfg.senderAddress;
    }

    const creds: ProviderCredentials = {
      apiKey: dto.apiKey,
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
      const result = await this.sender.send(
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
        },
        creds,
      );
      await this.emails.log({
        userId,
        provider: dto.provider,
        providerMessageId: result.id,
        status: result.ok ? (scheduledAtIso ? 'scheduled' : 'sent') : 'failed',
        fromName: dto.fromName,
        fromEmail,
        to,
        cc: cc?.length ? cc : undefined,
        bcc: bcc?.length ? bcc : undefined,
        subject,
        bodyPreview: htmlToPreview(html),
        body: html,
        scheduledAt: scheduledAtIso ? new Date(scheduledAtIso) : undefined,
        sentAt: result.ok && !scheduledAtIso ? new Date() : undefined,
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

export function htmlToPreview(html: string, max = 200): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
