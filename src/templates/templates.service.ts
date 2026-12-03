import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { toApi, toApiList } from '../common/api-doc';
import { FilesService } from '../files/files.service';
import { CreateTemplateDto, UpdateTemplateDto } from './dto/template.dto';
import { Template } from './template.schema';

@Injectable()
export class TemplatesService {
  constructor(
    @InjectModel(Template.name) private readonly templates: Model<Template>,
    private readonly files: FilesService,
  ) {}

  async list(userId: string) {
    const docs = await this.templates
      .find({ userId })
      .sort({ updatedAt: -1 })
      .lean()
      .exec();
    return toApiList(docs);
  }

  /** 409 when another template of this user already has `name` (any capitals). */
  private async assertNameFree(
    userId: string,
    name: string,
    exceptId?: string,
  ) {
    const filter: Record<string, unknown> = { userId, name };
    if (exceptId) filter.id = { $ne: exceptId };
    const clash = await this.templates
      .findOne(filter)
      .collation({ locale: 'en', strength: 2 })
      .lean()
      .exec();
    if (clash) {
      throw new ConflictException(
        `You already have a template called ${clash.name}. Pick another name.`,
      );
    }
  }

  async create(userId: string, dto: CreateTemplateDto) {
    assertHasBody(dto.body ?? '');
    await this.assertNameFree(userId, dto.name);
    const doc = await this.templates.create({
      userId,
      name: dto.name,
      subject: dto.subject,
      description: dto.description ?? '',
      body: dto.body ?? '',
      attachments: await this.files.metaMany(userId, dto.attachmentIds ?? []),
    });
    return toApi(doc.toObject());
  }

  async update(userId: string, id: string, dto: UpdateTemplateDto) {
    const set: Partial<Template> = {};
    if (dto.name !== undefined) {
      await this.assertNameFree(userId, dto.name, id);
      set.name = dto.name;
    }
    if (dto.body !== undefined) assertHasBody(dto.body);
    if (dto.subject !== undefined) set.subject = dto.subject;
    if (dto.description !== undefined) set.description = dto.description;
    if (dto.body !== undefined) set.body = dto.body;
    if (dto.attachmentIds !== undefined) {
      set.attachments = await this.files.metaMany(userId, dto.attachmentIds);
    }
    const doc = await this.templates
      .findOneAndUpdate({ id, userId }, { $set: set }, { new: true })
      .lean()
      .exec();
    if (!doc) throw new NotFoundException('Template not found');
    return toApi(doc);
  }

  async remove(userId: string, id: string) {
    const res = await this.templates.deleteOne({ id, userId }).exec();
    if (!res.deletedCount) throw new NotFoundException('Template not found');
    return { ok: true };
  }
}

/** A template needs some text or an image in its body. */
function assertHasBody(html: string) {
  const text = html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .trim();
  if (!text && !/<img\b/i.test(html)) {
    throw new BadRequestException('Add a message body to the template');
  }
}
