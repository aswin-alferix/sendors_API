import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { CONTENT_SCHEMA_OPTIONS, newId } from '../common/api-doc';

@Schema({
  ...CONTENT_SCHEMA_OPTIONS,
  collection: 'templates',
  timestamps: true,
})
export class Template {
  @Prop({ required: true, unique: true, default: newId })
  id!: string;

  @Prop({ required: true })
  userId!: string;

  @Prop({ required: true, trim: true, maxlength: 200 })
  name!: string;

  @Prop({ required: true, trim: true, maxlength: 500 })
  subject!: string;

  @Prop({ default: '', maxlength: 1000 })
  description!: string;

  /** HTML with [Placeholder] / {{placeholder}} tokens. */
  @Prop({ default: '' })
  body!: string;

  createdAt!: Date;
  updatedAt!: Date;
}

export type TemplateDocument = HydratedDocument<Template>;
export const TemplateSchema = SchemaFactory.createForClass(Template);
TemplateSchema.index({ userId: 1, updatedAt: -1 });
