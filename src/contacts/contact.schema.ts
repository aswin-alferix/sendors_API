import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { CONTENT_SCHEMA_OPTIONS, newId } from '../common/api-doc';

@Schema({ ...CONTENT_SCHEMA_OPTIONS, collection: 'contacts', timestamps: true })
export class Contact {
  @Prop({ required: true, unique: true, default: newId })
  id!: string;

  /** Owner's user id (ObjectId hex string). */
  @Prop({ required: true })
  userId!: string;

  @Prop({ required: true, trim: true, maxlength: 200 })
  name!: string;

  /** Stored as typed; lookups are case-insensitive. */
  @Prop({ required: true, trim: true, maxlength: 254 })
  email!: string;

  @Prop({ default: '', trim: true, maxlength: 200 })
  company!: string;

  @Prop({ default: '', trim: true, maxlength: 100 })
  role!: string;

  @Prop({ type: [String], default: [] })
  groups!: string[];

  /** Successful emails sent to this contact. */
  @Prop({ default: 0 })
  totalEmails!: number;

  createdAt!: Date;
  updatedAt!: Date;
}

export type ContactDocument = HydratedDocument<Contact>;
export const ContactSchema = SchemaFactory.createForClass(Contact);
ContactSchema.index({ userId: 1, createdAt: -1 });
