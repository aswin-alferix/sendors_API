import {
  BadRequestException,
  Controller,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../../auth/decorators/public.decorator';
import {
  MailCredentialsService,
  type KeyProvider,
  type WebhookTarget,
} from '../mail-credentials.service';
import { fromResendEvent, fromSendgridEvent } from './delivery-events';
import { DeliveryStatusService } from './delivery-status.service';
import {
  verifyResendSignature,
  verifySendgridSignature,
} from './webhook-signatures';

/** SendGrid batches events; anything bigger than this isn't from SendGrid. */
const MAX_SENDGRID_BATCH = 1000;

/**
 * Delivery events from the providers. Public (providers can't send our JWT)
 * and unthrottled (they send bursts); every request is authenticated by its
 * signature instead. The :token says whose secret to verify with.
 *
 * Answers: 200 {} once handled (also for events about emails we don't know,
 * so the provider stops retrying), 404 for an unknown token, 401 for a bad
 * signature.
 */
@Public()
@SkipThrottle()
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(
    private readonly credentials: MailCredentialsService,
    private readonly delivery: DeliveryStatusService,
  ) {}

  @Post('resend/:token')
  @HttpCode(200)
  async resend(
    @Param('token') token: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    const { target, body } = await this.authenticate(
      'resend',
      token,
      req,
      verifyResendSignature,
    );
    const eventId = String(req.headers['svix-id']);
    const ev = fromResendEvent(body, eventId);
    if (ev) {
      const result = await this.delivery.apply(target.userId, 'resend', ev);
      this.logger.debug(`resend ${ev.type} ${eventId}: ${result}`);
    }
    return {};
  }

  @Post('sendgrid/:token')
  @HttpCode(200)
  async sendgrid(
    @Param('token') token: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    const { target, body } = await this.authenticate(
      'sendgrid',
      token,
      req,
      verifySendgridSignature,
    );
    if (!Array.isArray(body) || body.length > MAX_SENDGRID_BATCH) {
      throw new BadRequestException();
    }
    for (const raw of body) {
      const ev = fromSendgridEvent(raw);
      if (!ev) continue;
      const result = await this.delivery.apply(target.userId, 'sendgrid', ev);
      this.logger.debug(`sendgrid ${ev.type} ${ev.eventId}: ${result}`);
    }
    return {};
  }

  /** Token → owner, then signature over the raw body, then JSON. */
  private async authenticate(
    provider: KeyProvider,
    token: string,
    req: RawBodyRequest<Request>,
    verify: (
      raw: Buffer,
      headers: Request['headers'],
      verifier: string,
    ) => boolean,
  ): Promise<{ target: WebhookTarget; body: unknown }> {
    const target = await this.credentials.webhookTarget(provider, token);
    if (!target) throw new NotFoundException();

    const raw = req.rawBody;
    if (!raw || !verify(raw, req.headers, target.verifier)) {
      this.logger.warn(`Rejected ${provider} webhook with a bad signature`);
      throw new UnauthorizedException();
    }
    try {
      return { target, body: JSON.parse(raw.toString('utf8')) as unknown };
    } catch {
      throw new BadRequestException();
    }
  }
}
