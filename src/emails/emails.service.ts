import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { toApiList } from '../common/api-doc';
import { Email, type EmailStatus } from './email.schema';

export type NewEmailLog = Omit<Email, 'id' | 'createdAt'>;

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
