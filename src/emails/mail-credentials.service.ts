import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { TokenCipherService } from '../common/crypto/token-cipher.service';
import { MailCredentials } from './mail-credentials.schema';

export const KEY_PROVIDERS = ['resend', 'sendgrid'] as const;
export type KeyProvider = (typeof KEY_PROVIDERS)[number];

export const isKeyProvider = (p: string): p is KeyProvider =>
  (KEY_PROVIDERS as readonly string[]).includes(p);

/**
 * Provider API keys kept on the server, encrypted, instead of in the
 * browser. The UI only ever sees whether a key is saved and its last 4
 * characters.
 */
@Injectable()
export class MailCredentialsService {
  private readonly logger = new Logger(MailCredentialsService.name);

  constructor(
    @InjectModel(MailCredentials.name)
    private readonly creds: Model<MailCredentials>,
    private readonly cipher: TokenCipherService,
  ) {}

  async status(userId: string) {
    const doc = await this.creds.findOne({ userId }).lean().exec();
    return {
      resend: doc?.resendApiKeyEnc
        ? { saved: true, hint: doc.resendApiKeyHint ?? '' }
        : { saved: false },
      sendgrid: doc?.sendgridApiKeyEnc
        ? { saved: true, hint: doc.sendgridApiKeyHint ?? '' }
        : { saved: false },
    };
  }

  async save(userId: string, provider: KeyProvider, apiKey: string) {
    const key = apiKey.trim();
    await this.creds
      .updateOne(
        { userId },
        {
          $set: {
            [`${provider}ApiKeyEnc`]: this.cipher.encrypt(key),
            [`${provider}ApiKeyHint`]: key.slice(-4),
          },
        },
        { upsert: true },
      )
      .exec();
    return this.status(userId);
  }

  async remove(userId: string, provider: KeyProvider) {
    await this.creds
      .updateOne(
        { userId },
        {
          $unset: {
            [`${provider}ApiKeyEnc`]: '',
            [`${provider}ApiKeyHint`]: '',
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
    const enc = doc?.[`${provider}ApiKeyEnc`];
    if (!enc) return undefined;
    try {
      return this.cipher.decrypt(enc);
    } catch (err) {
      this.logger.error(
        `Saved ${provider} key can't be decrypted: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }
}
