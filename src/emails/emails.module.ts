import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { ContactsModule } from '../contacts/contacts.module';
import { FilesModule } from '../files/files.module';
import { MailModule } from '../mail/mail.module';
import { SignaturesModule } from '../signatures/signatures.module';
import { DeliveryStatusService } from './delivery/delivery-status.service';
import {
  DeliveryCursor,
  DeliveryCursorSchema,
} from './delivery/graph/delivery-cursor.schema';
import { GraphBounceService } from './delivery/graph/graph-bounce.service';
import { ResendReconcileService } from './delivery/resend-reconcile.service';
import { WebhookRegistrationService } from './delivery/webhook-registration.service';
import { WebhooksController } from './delivery/webhooks.controller';
import { Email, EmailSchema } from './email.schema';
import { EmailsController } from './emails.controller';
import { EmailsService } from './emails.service';
import {
  MailCredentials,
  MailCredentialsSchema,
} from './mail-credentials.schema';
import { MailCredentialsService } from './mail-credentials.service';
import { MailTestService } from './mail-test.service';
import { SendService } from './send.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Email.name, schema: EmailSchema },
      { name: MailCredentials.name, schema: MailCredentialsSchema },
      { name: DeliveryCursor.name, schema: DeliveryCursorSchema },
    ]),
    // MicrosoftOAuthService: each user's own mailbox token for Microsoft 365.
    AuthModule,
    ContactsModule,
    SignaturesModule,
    MailModule,
    FilesModule,
  ],
  controllers: [EmailsController, WebhooksController],
  providers: [
    EmailsService,
    SendService,
    MailTestService,
    MailCredentialsService,
    WebhookRegistrationService,
    DeliveryStatusService,
    ResendReconcileService,
    GraphBounceService,
  ],
})
export class EmailsModule {}
