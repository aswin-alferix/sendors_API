import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { toApi, toApiList } from '../common/api-doc';
import { CreateTemplateDto, UpdateTemplateDto } from './dto/template.dto';
import { Template } from './template.schema';

@Injectable()
export class TemplatesService {
  constructor(
    @InjectModel(Template.name) private readonly templates: Model<Template>,
  ) {}

  async list(userId: string) {
    const docs = await this.templates
      .find({ userId })
      .sort({ updatedAt: -1 })
      .lean()
      .exec();
    return toApiList(docs);
  }

  async create(userId: string, dto: CreateTemplateDto) {
    const doc = await this.templates.create({
      userId,
      name: dto.name,
      subject: dto.subject,
      description: dto.description ?? '',
      body: dto.body ?? '',
    });
    return toApi(doc.toObject());
  }

  async update(userId: string, id: string, dto: UpdateTemplateDto) {
    const set: Partial<Template> = {};
    if (dto.name !== undefined) set.name = dto.name;
    if (dto.subject !== undefined) set.subject = dto.subject;
    if (dto.description !== undefined) set.description = dto.description;
    if (dto.body !== undefined) set.body = dto.body;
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
