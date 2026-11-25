import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { toApi, toApiList } from '../common/api-doc';
import { Contact } from './contact.schema';
import { CreateContactDto, UpdateContactDto } from './dto/contact.dto';

/** Case-insensitive string comparison for email lookups. */
const CASE_INSENSITIVE = { locale: 'en', strength: 2 } as const;

@Injectable()
export class ContactsService {
  constructor(
    @InjectModel(Contact.name) private readonly contacts: Model<Contact>,
  ) {}

  async list(userId: string) {
    const docs = await this.contacts
      .find({ userId })
      .sort({ createdAt: -1 })
      .lean()
      .exec();
    return toApiList(docs);
  }

  async create(userId: string, dto: CreateContactDto) {
    const doc = await this.contacts.create({
      userId,
      name: dto.name,
      email: dto.email,
      company: dto.company ?? '',
      role: dto.role ?? '',
      groups: dto.groups ?? [],
    });
    return toApi(doc.toObject());
  }

  async update(userId: string, id: string, dto: UpdateContactDto) {
    const set: Partial<Contact> = {};
    if (dto.name !== undefined) set.name = dto.name;
    if (dto.email !== undefined) set.email = dto.email;
    if (dto.company !== undefined) set.company = dto.company;
    if (dto.role !== undefined) set.role = dto.role;
    if (dto.groups !== undefined) set.groups = dto.groups;
    const doc = await this.contacts
      .findOneAndUpdate({ id, userId }, { $set: set }, { new: true })
      .lean()
      .exec();
    if (!doc) throw new NotFoundException('Contact not found');
    return toApi(doc);
  }

  async remove(userId: string, id: string) {
    const res = await this.contacts.deleteOne({ id, userId }).exec();
    if (!res.deletedCount) throw new NotFoundException('Contact not found');
    return { ok: true };
  }

  /** Contacts whose email matches any of `emails`, ignoring case. */
  findByEmails(userId: string, emails: string[]) {
    if (!emails.length) return Promise.resolve([]);
    return this.contacts
      .find({ userId, email: { $in: emails } })
      .collation(CASE_INSENSITIVE)
      .lean()
      .exec();
  }

  /** Bump totalEmails for contacts that were successfully emailed. */
  async recordEmailed(userId: string, emails: string[]) {
    if (!emails.length) return;
    await this.contacts
      .updateMany(
        { userId, email: { $in: emails } },
        { $inc: { totalEmails: 1 } },
        { collation: CASE_INSENSITIVE, timestamps: false },
      )
      .exec();
  }
}
