import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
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
  SaveMailKeyDto,
  SendEmailDto,
} from './dto/email.dto';
import {
  isKeyProvider,
  MailCredentialsService,
} from './mail-credentials.service';
import { EmailsService } from './emails.service';
import { MailTestService } from './mail-test.service';
import { SendService } from './send.service';

/** Microsoft 365: the Mail.Send token the browser got from MSAL (SPA sign-in). */
const GRAPH_TOKEN_HEADER = 'x-graph-token';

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
    private readonly credentials: MailCredentialsService,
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

  @Get('emails/:id')
  get(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.emails.get(user.id, id);
  }

  /** Bulk Send calls this in batches of 10; 60/min allows ~600 recipients a minute. */
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('send')
  async send(
    @CurrentUser() user: RequestUser,
    @Body() dto: SendEmailDto,
    @Res({ passthrough: true }) res: Response,
    @Headers(GRAPH_TOKEN_HEADER) graphToken?: string,
  ) {
    const outcome = await this.sendService.send(
      user.id,
      dto,
      graphToken || undefined,
    );
    res.status(outcome.status);
    return outcome.body;
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('mail/test')
  async test(
    @CurrentUser() user: RequestUser,
    @Body() dto: ProviderCredentialsDto,
    @Headers(GRAPH_TOKEN_HEADER) graphToken?: string,
  ) {
    // No key typed: test the one saved on the server.
    if (!dto.apiKey && isKeyProvider(dto.provider)) {
      dto.apiKey = await this.credentials.apiKey(user.id, dto.provider);
    }
    return this.mailTest.test(dto, user.id, graphToken || undefined);
  }

  /** Which provider keys are saved (never the keys themselves). */
  @Get('mail/credentials')
  credentialStatus(@CurrentUser() user: RequestUser) {
    return this.credentials.status(user.id);
  }

  @HttpCode(200)
  @Post('mail/credentials')
  saveKey(@CurrentUser() user: RequestUser, @Body() dto: SaveMailKeyDto) {
    return this.credentials.save(user.id, dto.provider, dto.apiKey);
  }

  @Delete('mail/credentials/:provider')
  removeKey(
    @CurrentUser() user: RequestUser,
    @Param('provider') provider: string,
  ) {
    if (!isKeyProvider(provider)) {
      throw new BadRequestException('Unknown provider');
    }
    return this.credentials.remove(user.id, provider);
  }
}
