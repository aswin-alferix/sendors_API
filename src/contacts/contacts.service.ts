import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { toApi, toApiList } from '../common/api-doc';
import { ContactLists } from './contact-lists.schema';
import { Contact } from './contact.schema';
import { DEFAULT_TEMPLATE_ROLES, type ImportRow } from './contacts-io';
import { CreateContactDto, UpdateContactDto } from './dto/contact.dto';

/** Case-insensitive string comparison for email lookups. */
const CASE_INSENSITIVE = { locale: 'en', strength: 2 } as const;

/** Contacts of a deleted role move here. */
export const FALLBACK_ROLE = 'Others';

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const hasName = (list: string[], name: string) =>
  list.some((n) => sameName(n, name));

@Injectable()
export class ContactsService {
  constructor(
    @InjectModel(Contact.name) private readonly contacts: Model<Contact>,
    @InjectModel(ContactLists.name)
    private readonly lists: Model<ContactLists>,
  ) {}

  async list(userId: string) {
    const docs = await this.contacts
      .find({ userId })
      .sort({ createdAt: -1 })
      .lean()
      .exec();
    return toApiList(docs);
  }

  /** 409 when another of this user's contacts already has `email`. */
  private async assertEmailFree(
    userId: string,
    email: string,
    exceptId?: string,
  ) {
    const filter: Record<string, unknown> = { userId, email };
    if (exceptId) filter.id = { $ne: exceptId };
    const clash = await this.contacts
      .findOne(filter)
      .collation(CASE_INSENSITIVE)
      .lean()
      .exec();
    if (clash) {
      throw new ConflictException(
        `${clash.name} already uses ${clash.email}. Edit that contact instead.`,
      );
    }
  }

  async create(userId: string, dto: CreateContactDto) {
    await this.assertEmailFree(userId, dto.email);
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
    if (dto.email !== undefined) {
      await this.assertEmailFree(userId, dto.email, id);
    }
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

  // ── Roles and groups ────────────────────────────────────────────────

  /** The user's role and group lists, plus any value a contact already uses. */
  async getLists(
    userId: string,
  ): Promise<{ roles: string[]; groups: string[] }> {
    const saved = await this.lists.findOne({ userId }).lean().exec();
    const [usedRoles, usedGroups] = await Promise.all([
      this.contacts.distinct('role', { userId }).exec(),
      this.contacts.distinct('groups', { userId }).exec(),
    ]);
    const merge = (base: string[], used: unknown[]) => {
      const out = [...base];
      for (const v of used) {
        if (typeof v === 'string' && v.trim() && !hasName(out, v)) out.push(v);
      }
      return out;
    };
    return {
      roles: merge(saved?.roles ?? [...DEFAULT_TEMPLATE_ROLES], usedRoles),
      groups: merge(saved?.groups ?? [], usedGroups),
    };
  }

  private async saveList(
    userId: string,
    field: 'roles' | 'groups',
    values: string[],
  ) {
    await this.lists
      .updateOne({ userId }, { $set: { [field]: values } }, { upsert: true })
      .exec();
  }

  async addRole(userId: string, name: string) {
    const { roles } = await this.getLists(userId);
    if (hasName(roles, name)) {
      throw new ConflictException(`There is already a role called ${name}`);
    }
    await this.saveList(userId, 'roles', [...roles, name]);
    return this.getLists(userId);
  }

  async renameRole(userId: string, from: string, to: string) {
    const { roles } = await this.getLists(userId);
    if (!roles.includes(from)) throw new NotFoundException('Role not found');
    if (roles.some((r) => r !== from && sameName(r, to))) {
      throw new ConflictException(`There is already a role called ${to}`);
    }
    await this.saveList(
      userId,
      'roles',
      roles.map((r) => (r === from ? to : r)),
    );
    const res = await this.contacts
      .updateMany({ userId, role: from }, { $set: { role: to } })
      .exec();
    return { ...(await this.getLists(userId)), contacts: res.modifiedCount };
  }

  /** Default roles stay. Contacts of the deleted role move to "Others". */
  async deleteRole(userId: string, name: string) {
    if (hasName(DEFAULT_TEMPLATE_ROLES, name)) {
      throw new BadRequestException('Default roles can’t be deleted');
    }
    const { roles } = await this.getLists(userId);
    if (!roles.includes(name)) throw new NotFoundException('Role not found');
    const remaining = roles.filter((r) => r !== name);
    const fallback =
      remaining.find((r) => sameName(r, FALLBACK_ROLE)) ??
      remaining[0] ??
      FALLBACK_ROLE;
    const res = await this.contacts
      .updateMany({ userId, role: name }, { $set: { role: fallback } })
      .exec();
    await this.saveList(userId, 'roles', remaining);
    return {
      ...(await this.getLists(userId)),
      movedTo: fallback,
      contacts: res.modifiedCount,
    };
  }

  async addGroup(userId: string, name: string) {
    const { groups } = await this.getLists(userId);
    if (hasName(groups, name)) {
      throw new ConflictException(`There is already a group called ${name}`);
    }
    await this.saveList(userId, 'groups', [...groups, name]);
    return this.getLists(userId);
  }

  async renameGroup(userId: string, from: string, to: string) {
    const { groups } = await this.getLists(userId);
    if (!groups.includes(from)) throw new NotFoundException('Group not found');
    if (groups.some((g) => g !== from && sameName(g, to))) {
      throw new ConflictException(`There is already a group called ${to}`);
    }
    await this.saveList(
      userId,
      'groups',
      groups.map((g) => (g === from ? to : g)),
    );
    const res = await this.contacts
      .updateMany(
        { userId, groups: from },
        { $set: { 'groups.$[g]': to } },
        { arrayFilters: [{ g: from }] },
      )
      .exec();
    return { ...(await this.getLists(userId)), contacts: res.modifiedCount };
  }

  async deleteGroup(userId: string, name: string) {
    const { groups } = await this.getLists(userId);
    if (!groups.includes(name)) throw new NotFoundException('Group not found');
    const res = await this.contacts
      .updateMany({ userId, groups: name }, { $pull: { groups: name } })
      .exec();
    await this.saveList(
      userId,
      'groups',
      groups.filter((g) => g !== name),
    );
    return { ...(await this.getLists(userId)), contacts: res.modifiedCount };
  }

  /** Save a new order; names not in the list are ignored, missing ones kept at the end. */
  async reorderGroups(userId: string, order: string[]) {
    const { groups } = await this.getLists(userId);
    const ordered = order.filter((g) => groups.includes(g));
    for (const g of groups) if (!ordered.includes(g)) ordered.push(g);
    await this.saveList(userId, 'groups', [...new Set(ordered)]);
    return this.getLists(userId);
  }

  /** Add the group to, or take it off, the given contacts. */
  async bulkGroup(
    userId: string,
    ids: string[],
    group: string,
    action: 'add' | 'remove',
  ) {
    if (action === 'add') {
      const { groups } = await this.getLists(userId);
      if (!groups.includes(group)) {
        await this.saveList(userId, 'groups', [...groups, group]);
      }
    }
    const res = await this.contacts
      .updateMany(
        { userId, id: { $in: ids } },
        action === 'add'
          ? { $addToSet: { groups: group } }
          : { $pull: { groups: group } },
      )
      .exec();
    return { updated: res.modifiedCount };
  }
}
