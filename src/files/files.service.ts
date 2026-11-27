import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { StoredFile } from './file.schema';

/** Largest single upload. Graph caps a whole message at ~3 MB anyway. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Image types we show inline in the editor and embed in emails. SVG is excluded (it can carry script). */
export const INLINE_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

export interface FileMeta {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  url: string;
}

export interface FileWithData extends FileMeta {
  data: Buffer;
}

export const fileUrl = (id: string) => `/api/files/${id}`;

/** Matches our file URLs inside email HTML, relative or absolute: .../api/files/<uuid>. */
export const FILE_URL_PATTERN =
  /(?:https?:\/\/[^"'\s>]+)?\/api\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

function toMeta(f: {
  id: string;
  filename: string;
  contentType: string;
  size: number;
}): FileMeta {
  return {
    id: f.id,
    filename: f.filename,
    contentType: f.contentType,
    size: f.size,
    url: fileUrl(f.id),
  };
}

/**
 * File bytes as a Buffer. `.lean()` returns Mongo's BSON Binary, not a Buffer,
 * and Buffer.from(Binary) silently gives an empty buffer.
 */
export function toBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  const bin = value as { buffer?: Uint8Array; position?: number } | null;
  if (bin?.buffer instanceof Uint8Array) {
    const bytes = bin.buffer;
    const length = bin.position ?? bytes.byteLength;
    return Buffer.from(bytes.buffer, bytes.byteOffset, length);
  }
  throw new Error('Stored file data is unreadable');
}

/** Keep a safe display name: no path parts or control characters. */
export function cleanFilename(name: string | undefined, fallback = 'file') {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\x00-\x1f\x7f"]/g, '').trim();
  return (cleaned || fallback).slice(0, 255);
}

@Injectable()
export class FilesService {
  constructor(
    @InjectModel(StoredFile.name) private readonly files: Model<StoredFile>,
  ) {}

  async save(
    userId: string,
    input: {
      filename?: string;
      contentType?: string;
      data: Buffer;
      source?: 'upload' | 'ai';
    },
  ): Promise<FileMeta> {
    if (!input.data?.length) throw new BadRequestException('The file is empty');
    if (input.data.length > MAX_FILE_BYTES) {
      throw new BadRequestException('Files can be at most 10 MB');
    }
    const doc = await this.files.create({
      userId,
      filename: cleanFilename(input.filename),
      contentType: (input.contentType || 'application/octet-stream')
        .toLowerCase()
        .slice(0, 200),
      size: input.data.length,
      source: input.source ?? 'upload',
      data: input.data,
    });
    return toMeta(doc);
  }

  /** One file with its bytes; owner only. */
  async get(userId: string, id: string): Promise<FileWithData> {
    const doc = await this.files
      .findOne({ id, userId })
      .select('+data')
      .lean()
      .exec();
    if (!doc) throw new NotFoundException('File not found');
    return { ...toMeta(doc), data: toBuffer(doc.data) };
  }

  /** Metadata for several files, in the order asked; unknown or foreign ids are an error. */
  async metaMany(userId: string, ids: string[]): Promise<FileMeta[]> {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const docs = await this.files
      .find({ id: { $in: unique }, userId })
      .lean()
      .exec();
    const byId = new Map(docs.map((d) => [d.id, d]));
    const missing = unique.filter((id) => !byId.has(id));
    if (missing.length) {
      throw new BadRequestException('Some attachments no longer exist');
    }
    return unique.map((id) => toMeta(byId.get(id)!));
  }

  /** Several files with bytes; ids the user doesn't own are skipped. */
  async getMany(userId: string, ids: string[]): Promise<FileWithData[]> {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const docs = await this.files
      .find({ id: { $in: unique }, userId })
      .select('+data')
      .lean()
      .exec();
    const byId = new Map(docs.map((d) => [d.id, d]));
    return unique
      .filter((id) => byId.has(id))
      .map((id) => {
        const d = byId.get(id)!;
        return { ...toMeta(d), data: toBuffer(d.data) };
      });
  }

  async remove(userId: string, id: string) {
    const res = await this.files.deleteOne({ id, userId }).exec();
    if (!res.deletedCount) throw new NotFoundException('File not found');
    return { ok: true };
  }
}
