import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomBytes } from 'node:crypto';
import { TokenCipherService } from '../common/crypto/token-cipher.service';
import { WebhookRegistrationService } from './delivery/webhook-registration.service';
import { MailCredentials } from './mail-credentials.schema';

export const KEY_PROVIDERS = ['resend', 'sendgrid'] as const;
export type KeyProvider = (typeof KEY_PROVIDERS)[number];

export const isKeyProvider = (p: string): p is KeyProvider =>
  (KEY_PROVIDERS as readonly string[]).includes(p);

/** Webhook URL tokens: 24 random bytes, base64url. */
export const WEBHOOK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;

/** Who owns a webhook URL, and what to verify its signatures with. */
export interface WebhookTarget {
  userId: string;
  /** Resend: whsec_ signing secret (decrypted). SendGrid: public key. */
  verifier: string;
}

type CredentialsDoc = MailCredentials & { _id?: unknown };

/** Reads a provider-specific string field, e.g. read(doc, 'resendWebhookId'). */
const read = (doc: object | null | undefined, key: string) =>
  doc
    ? ((doc as Record<string, unknown>)[key] as string | undefined)
    : undefined;

/** Field names per provider. */
const fields = (p: KeyProvider) =>
  ({
    keyEnc: `${p}ApiKeyEnc`,
    hint: `${p}ApiKeyHint`,
    webhookId: `${p}WebhookId`,
    token: `${p}WebhookToken`,
    // The Resend secret is encrypted; SendGrid's public key is not secret.
    verifier:
      p === 'resend' ? 'resendWebhookSecretEnc' : 'sendgridWebhookPublicKey',
    trackingError: `${p}TrackingError`,
  }) as const;

/**
 * Provider API keys kept on the server, encrypted, instead of in the
 * browser. The UI only ever sees whether a key is saved and its last 4
 * characters. Saving a key also registers a delivery webhook in that
 * provider account (when WEBHOOK_BASE_URL is set); removing it deletes it.
 */
@Injectable()
export class MailCredentialsService {
  private readonly logger = new Logger(MailCredentialsService.name);

  constructor(
    @InjectModel(MailCredentials.name)
    private readonly creds: Model<MailCredentials>,
    private readonly cipher: TokenCipherService,
    private readonly webhooks: WebhookRegistrationService,
  ) {}

  async status(userId: string) {
    const doc = await this.creds.findOne({ userId }).lean().exec();
    return {
      resend: this.providerStatus(doc, 'resend'),
      sendgrid: this.providerStatus(doc, 'sendgrid'),
    };
  }

  private providerStatus(doc: CredentialsDoc | null, provider: KeyProvider) {
    const f = fields(provider);
    const get = (k: string) => read(doc, k);
    if (!get(f.keyEnc)) return { saved: false };
    const tracking = !!(get(f.webhookId) && get(f.verifier));
    const trackingError = tracking
      ? undefined
      : (get(f.trackingError) ??
        (this.webhooks.enabled
          ? undefined
          : provider === 'resend'
            ? 'Live delivery tracking is off on this server. Resend results are checked every 10 minutes instead.'
            : 'Delivery tracking is off on this server.'));
    return {
      saved: true,
      hint: get(f.hint) ?? '',
      tracking,
      ...(trackingError ? { trackingError } : {}),
    };
  }

  async save(userId: string, provider: KeyProvider, apiKey: string) {
    const key = apiKey.trim();
    const f = fields(provider);
    const before = await this.creds.findOne({ userId }).lean().exec();
    await this.creds
      .updateOne(
        { userId },
        {
          $set: {
            [f.keyEnc]: this.cipher.encrypt(key),
            [f.hint]: key.slice(-4),
          },
        },
        { upsert: true },
      )
      .exec();
    await this.dropWebhook(before, provider);
    await this.registerWebhook(userId, provider, key, before);
    return this.status(userId);
  }

  async remove(userId: string, provider: KeyProvider) {
    const f = fields(provider);
    const before = await this.creds.findOne({ userId }).lean().exec();
    await this.dropWebhook(before, provider);
    await this.creds
      .updateOne(
        { userId },
        {
          $unset: {
            [f.keyEnc]: '',
            [f.hint]: '',
            [f.webhookId]: '',
            [f.verifier]: '',
            [f.trackingError]: '',
          },
        },
      )
      .exec();
    return this.status(userId);
  }

  /** The saved key, or undefined when none is saved or it can't be read. */
  async apiKey(
    userId: string,
    provider: KeyProvider,
  ): Promise<string | undefined> {
    const doc = await this.creds
      .findOne({ userId })
      .select(`${provider}ApiKeyEnc`)
      .lean()
      .exec();
    return this.decrypt(doc?.[`${provider}ApiKeyEnc`], `${provider} key`);
  }

  /** Resolves a webhook URL token to its owner; undefined for unknown tokens. */
  async webhookTarget(
    provider: KeyProvider,
    token: string,
  ): Promise<WebhookTarget | undefined> {
    if (!WEBHOOK_TOKEN_PATTERN.test(token)) return undefined;
    const f = fields(provider);
    const doc = await this.creds
      .findOne({ [f.token]: token })
      .select(`userId ${f.verifier}`)
      .lean()
      .exec();
    const stored = read(doc, f.verifier);
    if (!doc || !stored) return undefined;
    const verifier =
      provider === 'resend'
        ? this.decrypt(stored, 'Resend webhook secret')
        : stored;
    return verifier ? { userId: doc.userId, verifier } : undefined;
  }

  private decrypt(enc: string | undefined, what: string): string | undefined {
    if (!enc) return undefined;
    try {
      return this.cipher.decrypt(enc);
    } catch (err) {
      this.logger.error(
        `Saved ${what} can't be decrypted: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }

  /** Deletes the webhook made with the previous key, if there was one. */
  private async dropWebhook(
    before: CredentialsDoc | null,
    provider: KeyProvider,
  ): Promise<void> {
    const f = fields(provider);
    const get = (k: string) => read(before, k);
    const id = get(f.webhookId);
    const oldKey = this.decrypt(get(f.keyEnc), `${provider} key`);
    if (id && oldKey) await this.webhooks.unregister(provider, oldKey, id);
  }

  private async registerWebhook(
    userId: string,
    provider: KeyProvider,
    apiKey: string,
    before: CredentialsDoc | null,
  ): Promise<void> {
    const f = fields(provider);
    const clear = { [f.webhookId]: '', [f.verifier]: '' };
    if (!this.webhooks.enabled) {
      await this.creds
        .updateOne({ userId }, { $unset: { ...clear, [f.trackingError]: '' } })
        .exec();
      return;
    }

    // One token per user and provider, kept across key changes.
    const token =
      read(before, f.token) ?? randomBytes(24).toString('base64url');
    const result = await this.webhooks.register(provider, apiKey, token);
    if (result.ok) {
      await this.creds
        .updateOne(
          { userId },
          {
            $set: {
              [f.token]: token,
              [f.webhookId]: result.id,
              [f.verifier]:
                provider === 'resend'
                  ? this.cipher.encrypt(result.secret)
                  : result.secret,
            },
            $unset: { [f.trackingError]: '' },
          },
        )
        .exec();
      this.logger.log(`Delivery tracking on for ${provider} (user ${userId})`);
    } else {
      await this.creds
        .updateOne(
          { userId },
          {
            $set: { [f.token]: token, [f.trackingError]: result.error },
            $unset: clear,
          },
        )
        .exec();
      this.logger.warn(
        `Delivery tracking not registered for ${provider} (user ${userId}): ${result.error}`,
      );
    }
  }
}
