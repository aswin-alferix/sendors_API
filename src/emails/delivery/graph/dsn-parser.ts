/**
 * Just enough MIME to read a bounce report (RFC 3464 delivery status
 * notification, which is what Exchange Online NDRs are): the per-recipient
 * delivery-status fields, and our tracking header from the quoted original
 * message. No dependency; tolerant of whatever it can't read.
 */

const MAX_DEPTH = 6;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export interface DsnRecipient {
  /** The address as we sent it (Original-Recipient), else Final-Recipient. */
  recipient: string;
  /** failed | delayed | delivered | relayed | expanded */
  action: string;
  /** Enhanced status code, e.g. 5.1.1 */
  status?: string;
  /** Remote server's answer, e.g. "550 5.1.1 User unknown" */
  diagnostic?: string;
}

export interface ParsedDsn {
  recipients: DsnRecipient[];
  /** Our Email.id, from the x-sendora-email-id header of the quoted original. */
  emailId?: string;
}

interface Entity {
  headers: Record<string, string>;
  /** Raw header block, kept so quoted originals can be searched. */
  headerText: string;
  body: string;
}

function splitEntity(raw: string): Entity {
  const m = /\r?\n\r?\n/.exec(raw);
  const headerText = m ? raw.slice(0, m.index) : raw;
  const body = m ? raw.slice(m.index + m[0].length) : '';
  return { headers: parseFields(headerText), headerText, body };
}

/** "Name: value" fields with folded lines joined; names lower-cased; first wins. */
export function parseFields(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const unfolded = text.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    if (!(name in out)) out[name] = line.slice(i + 1).trim();
  }
  return out;
}

function contentType(headers: Record<string, string>) {
  const value = headers['content-type'] ?? 'text/plain';
  const type = value.split(';')[0].trim().toLowerCase();
  const boundary = /boundary\s*=\s*(?:"([^"]+)"|([^\s;]+))/i.exec(value);
  return { type, boundary: boundary?.[1] ?? boundary?.[2] };
}

function decodeBody(body: string, encoding: string | undefined): string {
  switch (encoding?.trim().toLowerCase()) {
    case 'base64':
      return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
    case 'quoted-printable':
      return Buffer.from(
        body
          .replace(/=\r?\n/g, '')
          .replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) =>
            String.fromCharCode(parseInt(hex, 16)),
          ),
        'latin1',
      ).toString('utf8');
    default:
      return body;
  }
}

interface Leaf {
  type: string;
  text: string;
}

/** Depth-first walk; multipart children and embedded messages are opened. */
function walk(raw: string, leaves: Leaf[], depth = 0): void {
  const entity = splitEntity(raw);
  const { type, boundary } = contentType(entity.headers);
  // Header blocks are searched too (the quoted original's headers live here).
  leaves.push({ type: 'headers', text: entity.headerText });
  if (depth >= MAX_DEPTH) return;

  if (type.startsWith('multipart/') && boundary) {
    const delimiter = `--${boundary}`;
    const chunks = entity.body.split(
      new RegExp(`\\r?\\n?${escapeRegExp(delimiter)}`),
    );
    // chunks[0] is the preamble; a chunk starting with "--" is the closing delimiter.
    for (const chunk of chunks.slice(1)) {
      if (chunk.startsWith('--')) break;
      walk(chunk.replace(/^[ \t]*\r?\n/, ''), leaves, depth + 1);
    }
    return;
  }

  const text = decodeBody(
    entity.body,
    entity.headers['content-transfer-encoding'],
  );
  if (type === 'message/rfc822' || type === 'message/global') {
    walk(text, leaves, depth + 1);
    return;
  }
  leaves.push({ type, text });
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** "rfc822; <a@x.com>" → "a@x.com" */
function address(field: string | undefined): string | undefined {
  if (!field) return undefined;
  const value = field.includes(';')
    ? field.slice(field.indexOf(';') + 1)
    : field;
  const clean = value.trim().replace(/^<|>$/g, '').trim();
  return clean.includes('@') ? clean : undefined;
}

/** "smtp; 550 5.1.1 ..." → "550 5.1.1 ..." */
function diagnostic(field: string | undefined): string | undefined {
  if (!field) return undefined;
  const value = /^[a-z-]+\s*;/i.test(field)
    ? field.slice(field.indexOf(';') + 1)
    : field;
  return value.trim() || undefined;
}

function parseDeliveryStatus(text: string): DsnRecipient[] {
  // Blocks are separated by blank lines; the first is per-message fields.
  const blocks = text.split(/\r?\n[ \t]*\r?\n/);
  const out: DsnRecipient[] = [];
  for (const block of blocks) {
    const f = parseFields(block);
    const recipient =
      address(f['original-recipient']) ?? address(f['final-recipient']);
    const action = f['action']?.toLowerCase().split(/\s/)[0];
    if (!recipient || !action) continue;
    out.push({
      recipient,
      action,
      status: /\d\.\d{1,3}\.\d{1,3}/.exec(f['status'] ?? '')?.[0],
      diagnostic: diagnostic(f['diagnostic-code']),
    });
  }
  return out;
}

export function parseDsn(mime: string): ParsedDsn {
  const leaves: Leaf[] = [];
  walk(mime, leaves);

  const recipients = leaves
    .filter(
      (l) =>
        l.type === 'message/delivery-status' ||
        l.type === 'message/global-delivery-status',
    )
    .flatMap((l) => parseDeliveryStatus(l.text));

  // The marker is in the quoted original: a header block, a
  // text/rfc822-headers part, or (non-standard bounces) the body text.
  const marker = new RegExp(`x-sendora-email-id:\\s*(${UUID})`, 'i');
  let emailId: string | undefined;
  for (const leaf of leaves) {
    const hit = marker.exec(leaf.text);
    if (hit) {
      emailId = hit[1].toLowerCase();
      break;
    }
  }
  return { recipients, emailId };
}
