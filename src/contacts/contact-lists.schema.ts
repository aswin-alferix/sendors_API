import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { CONTENT_SCHEMA_OPTIONS } from '../common/api-doc';

/**
 * Each user's own Role and Group lists for contacts. Lists stay saved even
 * when no contact uses an entry yet. Absent = never edited (roles fall back
 * to the defaults, groups to the ones contacts already have).
 */
@Schema({
  ...CONTENT_SCHEMA_OPTIONS,
  collection: 'contact_lists',
  timestamps: true,
})
export class ContactLists {
  @Prop({ required: true, unique: true })
  userId!: string;

  @Prop({ type: [String], default: undefined })
  roles?: string[];

  @Prop({ type: [String], default: undefined })
  groups?: string[];
}

export type ContactListsDocument = HydratedDocument<ContactLists>;
export const ContactListsSchema = SchemaFactory.createForClass(ContactLists);
