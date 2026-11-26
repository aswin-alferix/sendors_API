import { BadRequestException } from '@nestjs/common';
import {
  FILE_URL_PATTERN,
  INLINE_IMAGE_TYPES,
  type FileWithData,
} from '../files/files.service';
import type { MailAttachment, ProviderId } from './mail.types';

/**
 * Raw bytes allowed per email. Graph's sendMail takes ~4 MB of JSON, which is
 * about 3 MB of files once base64-encoded; Resend and SendGrid allow more.
 */
export const MAX_ATTACHMENT_BYTES: Record<ProviderId, number> = {
  graph: 3 * 1024 * 1024,
  resend: 25 * 1024 * 1024,
  sendgrid: 25 * 1024 * 1024,
  ses: 10 * 1024 * 1024,
};

/** Ids of our files referenced in the HTML (editor images use /api/files/<id>). */
export function findFileIds(html: string): string[] {
  const ids = new Set<string>();
  for (const m of html.matchAll(FILE_URL_PATTERN)) ids.add(m[1].toLowerCase());
  return [...ids];
}

/** Point the HTML's image URLs at the inline attachments (cid:<id>). */
export function useInlineCids(html: string, inlineIds: Set<string>): string {
  if (!inlineIds.size) return html;
  return html.replace(FILE_URL_PATTERN, (url: string, id: string) =>
    inlineIds.has(id.toLowerCase()) ? `cid:${id.toLowerCase()}` : url,
  );
}

/**
 * Attachments for one send: the chosen files, plus every image the body shows
 * from /api/files (sent inline so recipients see it without signing in).
 */
export function buildAttachments(
  provider: ProviderId,
  html: string,
  attachmentIds: string[],
  files: FileWithData[],
): { attachments: MailAttachment[]; inlineIds: Set<string> } {
  const byId = new Map(files.map((f) => [f.id.toLowerCase(), f]));
  const attachments: MailAttachment[] = [];

  for (const id of new Set(attachmentIds.map((i) => i.toLowerCase()))) {
    const f = byId.get(id);
    if (!f) {
      throw new BadRequestException(
        'An attachment no longer exists. Remove it and try again.',
      );
    }
    attachments.push({
      filename: f.filename,
      contentType: f.contentType,
      content: f.data,
    });
  }

  const inlineIds = new Set<string>();
  for (const id of findFileIds(html)) {
    const f = byId.get(id);
    if (!f || !INLINE_IMAGE_TYPES.has(f.contentType)) continue;
    inlineIds.add(id);
    attachments.push({
      filename: f.filename,
      contentType: f.contentType,
      content: f.data,
      contentId: id,
    });
  }

  const total = attachments.reduce((n, a) => n + a.content.length, 0);
  const limit = MAX_ATTACHMENT_BYTES[provider];
  if (total > limit) {
    const mb = (b: number) => (b / 1024 / 1024).toFixed(1);
    throw new BadRequestException(
      `Attachments and images add up to ${mb(total)} MB; ${provider === 'graph' ? 'Microsoft 365' : 'this provider'} allows ${mb(limit)} MB per email. Remove or shrink some files.`,
    );
  }
  return { attachments, inlineIds };
}
