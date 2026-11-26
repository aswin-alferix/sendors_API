import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { toApi, toApiList } from '../common/api-doc';
import { Contact } from './contact.schema';
import type { ImportRow } from './contacts-io';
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

  /**
   * Save imported rows. Existing contacts (same email, any capitals) are
   * skipped, or with mode "update" get name/company/role replaced and groups
   * merged.
   */
  async importRows(
    userId: string,
    rows: ImportRow[],
    mode: 'skip' | 'update',
  ): Promise<{ created: number; updated: number; skipped: number }> {
    const existing = await this.findByEmails(
      userId,
      rows.map((r) => r.email),
    );
    const byEmail = new Map(existing.map((c) => [c.email.toLowerCase(), c]));

    const toCreate: Partial<Contact>[] = [];
    let updated = 0;
    let skipped = 0;
    for (const r of rows) {
      const current = byEmail.get(r.email.toLowerCase());
      if (!current) {
        toCreate.push({
          userId,
          name: r.name,
          email: r.email,
          company: r.company,
          role: r.role,
          groups: r.groups,
        });
      } else if (mode === 'update') {
        await this.contacts
          .updateOne(
            { id: current.id, userId },
            {
              $set: {
                name: r.name || current.name,
                company: r.company || current.company,
                role: r.role || current.role,
                groups: [...new Set([...current.groups, ...r.groups])],
              },
            },
          )
          .exec();
        updated++;
      } else {
        skipped++;
      }
    }
    if (toCreate.length) {
      await this.contacts.insertMany(toCreate, { ordered: false });
    }
    return { created: toCreate.length, updated, skipped };
  }

  /** Everything this user has, for export. */
  async exportAll(userId: string) {
    return this.contacts.find({ userId }).sort({ name: 1 }).lean().exec();
  }

  /**
   * Give another user their own copies of some contacts. Later edits on either
   * side don't affect the other. Contacts the recipient already has (same
   * email) are skipped, not overwritten.
   */
  async shareCopies(
    fromUserId: string,
    toUserId: string,
    contactIds: string[],
  ): Promise<{ copied: number; skipped: number; notFound: number }> {
    const source = await this.contacts
      .find({ userId: fromUserId, id: { $in: contactIds } })
      .lean()
      .exec();
    const already = await this.findByEmails(
      toUserId,
      source.map((c) => c.email),
    );
    const has = new Set(already.map((c) => c.email.toLowerCase()));
    const copies = source
      .filter((c) => !has.has(c.email.toLowerCase()))
      .map((c) => ({
        userId: toUserId,
        name: c.name,
        email: c.email,
        company: c.company,
        role: c.role,
        groups: c.groups,
      }));
    if (copies.length) {
      await this.contacts.insertMany(copies, { ordered: false });
    }
    return {
      copied: copies.length,
      skipped: source.length - copies.length,
      notFound: contactIds.length - source.length,
    };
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
