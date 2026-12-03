import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ContactsModule } from '../contacts/contacts.module';
import { FilesModule } from '../files/files.module';
import { MailModule } from '../mail/mail.module';
import { SignaturesModule } from '../signatures/signatures.module';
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
    ]),
    ContactsModule,
    SignaturesModule,
    MailModule,
    FilesModule,
  ],
  controllers: [EmailsController],
  providers: [
    EmailsService,
    SendService,
    MailTestService,
    MailCredentialsService,
  ],
})
export class EmailsModule {}
