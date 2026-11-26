import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { RequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/roles';
import {
  ListEmailsQueryDto,
  ProviderCredentialsDto,
  SendEmailDto,
} from './dto/email.dto';
import { EmailsService } from './emails.service';
import { MailTestService } from './mail-test.service';
import { SendService } from './send.service';

/**
 * Paths match the old Next.js routes (/api/emails, /api/send, /api/mail/test)
 * so the UI calls them unchanged through its /api proxy.
 */
@Roles('admin')
@Controller()
export class EmailsController {
  constructor(
    private readonly emails: EmailsService,
    private readonly sendService: SendService,
    private readonly mailTest: MailTestService,
  ) {}

  @Get('emails')
  async list(
    @CurrentUser() user: RequestUser,
    @Query() query: ListEmailsQueryDto,
  ) {
    return {
      items: await this.emails.list(user.id, {
        status: query.status,
        limit: query.limit,
      }),
    };
  }

  /** Bulk Send calls this in batches of 10; 60/min allows ~600 recipients a minute. */
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('send')
  async send(
    @CurrentUser() user: RequestUser,
    @Body() dto: SendEmailDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const outcome = await this.sendService.send(user.id, dto);
    res.status(outcome.status);
    return outcome.body;
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('mail/test')
  test(@Body() dto: ProviderCredentialsDto) {
    return this.mailTest.test(dto);
  }
}
