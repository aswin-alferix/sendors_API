import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { CONTENT_SCHEMA_OPTIONS, newId } from '../common/api-doc';

@Schema({
  ...CONTENT_SCHEMA_OPTIONS,
  collection: 'signatures',
  timestamps: true,
})
export class Signature {
  @Prop({ required: true, unique: true, default: newId })
  id!: string;

  @Prop({ required: true })
  userId!: string;

  @Prop({ required: true, trim: true, maxlength: 200 })
  name!: string;

  /** HTML. */
  @Prop({ default: '' })
  content!: string;

  /** Exactly one signature per user is the default (appended to emails). */
  @Prop({ default: false })
  isDefault!: boolean;

  createdAt!: Date;
  updatedAt!: Date;
}

export type SignatureDocument = HydratedDocument<Signature>;
export const SignatureSchema = SchemaFactory.createForClass(Signature);
SignatureSchema.index({ userId: 1, createdAt: 1 });
