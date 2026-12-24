import {
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify,
} from 'node:crypto';

/** Webhooks older or newer than this are rejected (replay protection). */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

function withinTolerance(timestamp: string, nowMs: number): boolean {
  if (!/^\d+$/.test(timestamp)) return false;
  return (
    Math.abs(nowMs / 1000 - Number(timestamp)) <= SIGNATURE_TOLERANCE_SECONDS
  );
}

const header = (
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined => {
  const v = headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * Resend signs webhooks with Svix: HMAC-SHA256 over "<svix-id>.<svix-timestamp>.<body>"
 * keyed with the base64 part of the whsec_ secret. svix-signature holds one
 * or more space-separated "v1,<base64>" values.
 */
export function verifyResendSignature(
  raw: Buffer,
  headers: Record<string, string | string[] | undefined>,
  secret: string,
  nowMs = Date.now(),
): boolean {
  const id = header(headers, 'svix-id');
  const ts = header(headers, 'svix-timestamp');
  const sigHeader = header(headers, 'svix-signature');
  if (!id || !ts || !sigHeader || !withinTolerance(ts, nowMs)) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key)
    .update(`${id}.${ts}.`)
    .update(raw)
    .digest();
  return sigHeader.split(' ').some((part) => {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) return false;
    const given = Buffer.from(sig, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export const SENDGRID_SIGNATURE_HEADER =
  'x-twilio-email-event-webhook-signature';
export const SENDGRID_TIMESTAMP_HEADER =
  'x-twilio-email-event-webhook-timestamp';

/**
 * SendGrid signs the Event Webhook with ECDSA (P-256, SHA-256) over
 * "<timestamp><body>". The public key comes from the signed-webhook API as
 * base64 DER (SubjectPublicKeyInfo).
 */
export function verifySendgridSignature(
  raw: Buffer,
  headers: Record<string, string | string[] | undefined>,
  publicKeyB64: string,
  nowMs = Date.now(),
): boolean {
  const signature = header(headers, SENDGRID_SIGNATURE_HEADER);
  const ts = header(headers, SENDGRID_TIMESTAMP_HEADER);
  if (!signature || !ts || !withinTolerance(ts, nowMs)) return false;
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKeyB64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    return verify(
      'sha256',
      Buffer.concat([Buffer.from(ts, 'utf8'), raw]),
      key,
      Buffer.from(signature, 'base64'),
    );
  } catch {
    return false;
  }
}
