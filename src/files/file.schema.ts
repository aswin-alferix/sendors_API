import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { CONTENT_SCHEMA_OPTIONS, newId } from '../common/api-doc';

/**
 * An uploaded or AI-generated file: template images, email attachments.
 * Stored in Mongo (files are capped well below the 16 MB document limit).
 */
@Schema({
  ...CONTENT_SCHEMA_OPTIONS,
  collection: 'files',
  timestamps: { createdAt: true, updatedAt: false },
})
export class StoredFile {
  @Prop({ required: true, unique: true, default: newId })
  id!: string;

  @Prop({ required: true, index: true })
  userId!: string;

  @Prop({ required: true, trim: true, maxlength: 255 })
  filename!: string;

  @Prop({ required: true })
  contentType!: string;

  @Prop({ required: true })
  size!: number;

  /** How it was made: a plain upload, or by OpenAI. */
  @Prop({ type: String, enum: ['upload', 'ai'], default: 'upload' })
  source!: 'upload' | 'ai';

  @Prop({ type: Buffer, required: true, select: false })
  data!: Buffer;

  createdAt!: Date;
}

export type StoredFileDocument = HydratedDocument<StoredFile>;
export const StoredFileSchema = SchemaFactory.createForClass(StoredFile);
