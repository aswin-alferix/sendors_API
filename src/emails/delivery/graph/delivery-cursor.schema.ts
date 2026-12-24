import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** Where a mailbox poller got to, so a restart doesn't re-read or skip mail. */
@Schema({ collection: 'delivery_cursors', versionKey: false })
export class DeliveryCursor {
  @Prop({ required: true, unique: true })
  key!: string;

  /** receivedDateTime of the newest message handled. */
  @Prop({ required: true })
  since!: Date;

  /** Recently handled message ids (the next query starts at `since`, inclusive). */
  @Prop({ type: [String], default: [] })
  seenIds!: string[];
}

export const DeliveryCursorSchema =
  SchemaFactory.createForClass(DeliveryCursor);
