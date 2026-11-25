import { Module } from '@nestjs/common';
import { GraphMailService } from './graph-mail.service';
import { MailSenderService } from './mail-sender.service';

@Module({
  providers: [GraphMailService, MailSenderService],
  exports: [GraphMailService, MailSenderService],
})
export class MailModule {}
