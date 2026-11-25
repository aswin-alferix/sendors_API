import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { toApi, toApiList } from '../common/api-doc';
import { CreateSignatureDto, UpdateSignatureDto } from './dto/signature.dto';
import { Signature } from './signature.schema';

@Injectable()
export class SignaturesService {
  constructor(
    @InjectModel(Signature.name)
    private readonly signatures: Model<Signature>,
  ) {}

  async list(userId: string) {
    const docs = await this.signatures
      .find({ userId })
      .sort({ createdAt: 1 })
      .lean()
      .exec();
    return toApiList(docs);
  }

  /** The first signature a user creates becomes their default. */
  async create(userId: string, dto: CreateSignatureDto) {
    const existing = await this.signatures.countDocuments({ userId }).exec();
    const doc = await this.signatures.create({
      userId,
      name: dto.name,
      content: dto.content ?? '',
      isDefault: existing === 0,
    });
    return toApi(doc.toObject());
  }

  async update(userId: string, id: string, dto: UpdateSignatureDto) {
    const exists = await this.signatures.exists({ id, userId }).exec();
    if (!exists) throw new NotFoundException('Signature not found');

    // Making one the default clears the flag on the others.
    if (dto.isDefault === true) {
      await this.signatures
        .updateMany(
          { userId, id: { $ne: id }, isDefault: true },
          { $set: { isDefault: false } },
        )
        .exec();
    }

    const set: Partial<Signature> = {};
    if (dto.name !== undefined) set.name = dto.name;
    if (dto.content !== undefined) set.content = dto.content;
    if (dto.isDefault !== undefined) set.isDefault = dto.isDefault;
    const doc = await this.signatures
      .findOneAndUpdate({ id, userId }, { $set: set }, { new: true })
      .lean()
      .exec();
    if (!doc) throw new NotFoundException('Signature not found');
    return toApi(doc);
  }

  /** Deleting the default promotes the oldest remaining signature. */
  async remove(userId: string, id: string) {
    const target = await this.signatures
      .findOneAndDelete({ id, userId })
      .lean()
      .exec();
    if (!target) throw new NotFoundException('Signature not found');
    if (target.isDefault) {
      const next = await this.signatures
        .findOne({ userId })
        .sort({ createdAt: 1 })
        .lean()
        .exec();
      if (next) {
        await this.signatures
          .updateOne({ id: next.id, userId }, { $set: { isDefault: true } })
          .exec();
      }
    }
    return { ok: true };
  }

  async defaultContent(userId: string): Promise<string> {
    const sig = await this.signatures
      .findOne({ userId, isDefault: true })
      .lean()
      .exec();
    return sig?.content ?? '';
  }
}
