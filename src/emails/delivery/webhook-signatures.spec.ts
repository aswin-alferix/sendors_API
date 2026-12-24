import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import {
  verifyResendSignature,
  verifySendgridSignature,
} from './webhook-signatures';

const NOW_MS = 1_764_756_000_000;
const ts = String(NOW_MS / 1000);
const body = Buffer.from('{"type":"email.delivered","data":{}}');

describe('verifyResendSignature', () => {
  const rawKey = Buffer.from('0123456789abcdef0123456789abcdef');
  const secret = `whsec_${rawKey.toString('base64')}`;
  const signature = (payload: Buffer, id = 'msg_1', t = ts) =>
    createHmac('sha256', rawKey)
      .update(`${id}.${t}.${payload.toString('utf8')}`)
      .digest('base64');
  const headers = (over: Record<string, string> = {}) => ({
    'svix-id': 'msg_1',
    'svix-timestamp': ts,
    'svix-signature': `v1,${signature(body)}`,
    ...over,
  });

  it('accepts a valid signature', () => {
    expect(verifyResendSignature(body, headers(), secret, NOW_MS)).toBe(true);
  });

  it('accepts when any of several signatures matches', () => {
    const h = headers({
      'svix-signature': `v1,AAAA v1,${signature(body)}`,
    });
    expect(verifyResendSignature(body, h, secret, NOW_MS)).toBe(true);
  });

  it('rejects a tampered body, wrong secret or missing headers', () => {
    expect(
      verifyResendSignature(Buffer.from('{}'), headers(), secret, NOW_MS),
    ).toBe(false);
    expect(
      verifyResendSignature(
        body,
        headers(),
        `whsec_${Buffer.from('x'.repeat(32)).toString('base64')}`,
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      verifyResendSignature(body, { 'svix-id': 'msg_1' }, secret, NOW_MS),
    ).toBe(false);
  });

  it('rejects timestamps outside 5 minutes, and non-numeric ones', () => {
    const old = String(NOW_MS / 1000 - 301);
    expect(
      verifyResendSignature(
        body,
        headers({
          'svix-timestamp': old,
          'svix-signature': `v1,${signature(body, 'msg_1', old)}`,
        }),
        secret,
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      verifyResendSignature(
        body,
        headers({ 'svix-timestamp': 'abc' }),
        secret,
        NOW_MS,
      ),
    ).toBe(false);
  });
});

describe('verifySendgridSignature', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const publicKeyB64 = publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64');
  const sgSign = (payload: Buffer, t = ts) =>
    sign(
      'sha256',
      Buffer.concat([Buffer.from(t), payload]),
      privateKey,
    ).toString('base64');
  const headers = (over: Record<string, string> = {}) => ({
    'x-twilio-email-event-webhook-signature': sgSign(body),
    'x-twilio-email-event-webhook-timestamp': ts,
    ...over,
  });

  it('accepts a valid signature', () => {
    expect(verifySendgridSignature(body, headers(), publicKeyB64, NOW_MS)).toBe(
      true,
    );
  });

  it('rejects a tampered body or a different key', () => {
    expect(
      verifySendgridSignature(
        Buffer.from('[]'),
        headers(),
        publicKeyB64,
        NOW_MS,
      ),
    ).toBe(false);
    const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      .publicKey.export({ format: 'der', type: 'spki' })
      .toString('base64');
    expect(verifySendgridSignature(body, headers(), other, NOW_MS)).toBe(false);
  });

  it('rejects an expired timestamp and a malformed key', () => {
    const old = String(NOW_MS / 1000 - 600);
    expect(
      verifySendgridSignature(
        body,
        headers({
          'x-twilio-email-event-webhook-timestamp': old,
          'x-twilio-email-event-webhook-signature': sgSign(body, old),
        }),
        publicKeyB64,
        NOW_MS,
      ),
    ).toBe(false);
    expect(verifySendgridSignature(body, headers(), 'not-a-key', NOW_MS)).toBe(
      false,
    );
  });
});
