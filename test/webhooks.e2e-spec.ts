import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import request from 'supertest';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../src/auth/guards/roles.guard';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { DeliveryStatusService } from '../src/emails/delivery/delivery-status.service';
import { WebhooksController } from '../src/emails/delivery/webhooks.controller';
import { MailCredentialsService } from '../src/emails/mail-credentials.service';
import { UsersService } from '../src/users/users.service';

/**
 * Delivery webhooks over HTTP, with the real global guards, throttler,
 * validation pipe and raw-body parsing. Persistence is mocked.
 */
describe('Delivery webhooks HTTP (e2e)', () => {
  let app: INestApplication;
  const TOKEN = 'T'.repeat(32);
  const resendKey = Buffer.from('0123456789abcdef0123456789abcdef');
  const resendSecret = `whsec_${resendKey.toString('base64')}`;
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const sendgridPublicKey = publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64');

  const credentials = { webhookTarget: jest.fn() };
  const delivery = { apply: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        JwtModule.register({ secret: 's'.repeat(32) }),
        // Tight limit: webhook routes must not be throttled at all.
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 2 }]),
      ],
      controllers: [WebhooksController],
      providers: [
        { provide: MailCredentialsService, useValue: credentials },
        { provide: DeliveryStatusService, useValue: delivery },
        { provide: UsersService, useValue: { findById: jest.fn() } },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });

  beforeEach(() => {
    credentials.webhookTarget.mockImplementation(
      (provider: string, token: string) =>
        Promise.resolve(
          token !== TOKEN
            ? undefined
            : {
                userId: 'u1',
                verifier:
                  provider === 'resend' ? resendSecret : sendgridPublicKey,
              },
        ),
    );
    delivery.apply.mockResolvedValue('applied');
  });
  afterEach(() => jest.resetAllMocks());
  afterAll(() => app.close());

  // A body with extra whitespace: signatures must cover the exact bytes.
  const resendBody = `{ "type": "email.bounced",  "created_at": "2026-12-03T10:02:13Z",
    "data": { "email_id": "re-1", "to": ["b@y.com"], "tags": { "sendora_email_id": "email-1" },
      "bounce": { "message": "550 5.1.1 User unknown", "type": "Permanent" } } }`;

  function resendHeaders(body: string, id = 'msg_1') {
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', resendKey)
      .update(`${id}.${ts}.${body}`)
      .digest('base64');
    return {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': ts,
      'svix-signature': `v1,${sig}`,
    };
  }

  it('accepts a signed Resend event without a session and applies it', async () => {
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer())
        .post(`/api/webhooks/resend/${TOKEN}`)
        .set(resendHeaders(resendBody, `msg_${i}`))
        .send(resendBody)
        .expect(200, {});
    }
    expect(delivery.apply).toHaveBeenCalledTimes(3);
    expect(delivery.apply).toHaveBeenCalledWith(
      'u1',
      'resend',
      expect.objectContaining({
        eventId: 'msg_0',
        status: 'bounced',
        emailId: 'email-1',
        recipient: 'b@y.com',
        error: '550 5.1.1 User unknown',
      }),
    );
  });

  it('rejects a bad Resend signature with 401 and no details', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/webhooks/resend/${TOKEN}`)
      .set(resendHeaders('{"other":"body"}'))
      .send(resendBody)
      .expect(401);
    expect(JSON.stringify(res.body)).not.toMatch(/signature|secret|whsec/i);
    expect(delivery.apply).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown token', async () => {
    await request(app.getHttpServer())
      .post(`/api/webhooks/resend/${'X'.repeat(32)}`)
      .set(resendHeaders(resendBody))
      .send(resendBody)
      .expect(404);
  });

  it('answers 200 for events about emails it does not know', async () => {
    delivery.apply.mockResolvedValue('unknown_email');
    await request(app.getHttpServer())
      .post(`/api/webhooks/resend/${TOKEN}`)
      .set(resendHeaders(resendBody))
      .send(resendBody)
      .expect(200);
  });

  it('applies every event in a signed SendGrid batch', async () => {
    const body = JSON.stringify([
      {
        event: 'delivered',
        email: 'a@x.com',
        timestamp: 1764756133,
        sg_event_id: 'ev1',
        sg_message_id: 'MSG.filter1',
        sendora_email_id: 'email-1',
      },
      { event: 'open', sg_event_id: 'ev2' },
      {
        event: 'bounce',
        type: 'blocked',
        email: 'b@y.com',
        reason: 'spam policy',
        timestamp: 1764756140,
        sg_event_id: 'ev3',
        sg_message_id: 'MSG.filter1',
      },
    ]);
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = sign(
      'sha256',
      Buffer.from(ts + body),
      privateKey,
    ).toString('base64');

    await request(app.getHttpServer())
      .post(`/api/webhooks/sendgrid/${TOKEN}`)
      .set({
        'content-type': 'application/json',
        'x-twilio-email-event-webhook-signature': signature,
        'x-twilio-email-event-webhook-timestamp': ts,
      })
      .send(body)
      .expect(200, {});

    expect(delivery.apply).toHaveBeenCalledTimes(2);
    expect(delivery.apply).toHaveBeenLastCalledWith(
      'u1',
      'sendgrid',
      expect.objectContaining({
        eventId: 'ev3',
        status: 'bounced',
        errorType: 'blocked',
        providerMessageId: 'MSG',
      }),
    );
  });

  it('rejects an unsigned SendGrid batch', async () => {
    await request(app.getHttpServer())
      .post(`/api/webhooks/sendgrid/${TOKEN}`)
      .set('content-type', 'application/json')
      .send('[]')
      .expect(401);
  });
});
