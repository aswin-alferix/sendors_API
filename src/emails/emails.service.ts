import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { toApi, toApiList } from '../common/api-doc';
import { Email, type EmailStatus } from './email.schema';

/** `id` is normally created before sending, so the provider can be given it as a tag. */
export type NewEmailLog = Omit<Email, 'id' | 'createdAt'> & { id?: string };

@Injectable()
export class EmailsService {
  private readonly logger = new Logger(EmailsService.name);

  constructor(@InjectModel(Email.name) private readonly emails: Model<Email>) {}

  async list(userId: string, opts: { status?: EmailStatus; limit: number }) {
    const filter: { userId: string; status?: EmailStatus } = { userId };
    if (opts.status) filter.status = opts.status;
    const docs = await this.emails
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(opts.limit)
      .lean()
      .exec();
    return toApiList(docs);
  }

  async get(userId: string, id: string) {
    const doc = await this.emails.findOne({ userId, id }).lean().exec();
    if (!doc) throw new NotFoundException('Email not found');
    return toApi(doc);
  }

  /** Never throws: a failed log must not turn a successful send into an error. */
  async log(entry: NewEmailLog): Promise<void> {
    try {
      await this.emails.create(entry);
    } catch (err) {
      this.logger.error(
        `Failed to log email: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
