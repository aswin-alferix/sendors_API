import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ContactsController } from '../src/contacts/contacts.controller';
import { ContactsService } from '../src/contacts/contacts.service';
import { EmailsController } from '../src/emails/emails.controller';
import { EmailsService } from '../src/emails/emails.service';
import { MailTestService } from '../src/emails/mail-test.service';
import { SendService } from '../src/emails/send.service';
import { TemplatesController } from '../src/templates/templates.controller';
import { TemplatesService } from '../src/templates/templates.service';

/**
 * HTTP wiring for the content + sending routes the UI calls through its
 * /api proxy. Persistence and providers are mocked; no database needed.
 */
describe('Content & sending HTTP (e2e)', () => {
  let app: INestApplication;
  let cookie: string;
  const contacts = {
    list: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
  };
  const templates = { list: jest.fn(), create: jest.fn() };
  const emails = { list: jest.fn() };
  const sendService = { send: jest.fn() };
  const mailTest = { test: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        JwtModule.register({
          secret: 's'.repeat(32),
          signOptions: { issuer: 'sendora-api' },
          verifyOptions: { issuer: 'sendora-api' },
        }),
      ],
      controllers: [ContactsController, TemplatesController, EmailsController],
      providers: [
        { provide: ContactsService, useValue: contacts },
        { provide: TemplatesService, useValue: templates },
        { provide: EmailsService, useValue: emails },
        { provide: SendService, useValue: sendService },
        { provide: MailTestService, useValue: mailTest },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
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
    const token = await moduleRef.get(JwtService).signAsync({ sub: 'u1' });
    cookie = `sendora_at=${token}`;
  });

  afterEach(() => jest.resetAllMocks());
  afterAll(() => app.close());

  it('requires sign-in for every content route', async () => {
    for (const path of ['/api/contacts', '/api/templates', '/api/emails']) {
      await request(app.getHttpServer()).get(path).expect(401);
    }
    await request(app.getHttpServer()).post('/api/send').send({}).expect(401);
  });

  it('lists contacts for the signed-in user in the UI shape', async () => {
    contacts.list.mockResolvedValue([{ id: 'c1', name: 'Jane' }]);
    const res = await request(app.getHttpServer())
      .get('/api/contacts')
      .set('Cookie', cookie)
      .expect(200);
    expect(res.body).toEqual({ items: [{ id: 'c1', name: 'Jane' }] });
    expect(contacts.list).toHaveBeenCalledWith('u1');
  });

  it('accepts the id the UI sends on edit, but rejects unknown fields', async () => {
    contacts.update.mockResolvedValue({ id: 'c1' });
    await request(app.getHttpServer())
      .patch('/api/contacts/c1')
      .set('Cookie', cookie)
      .send({
        id: 'c1',
        name: ' Jane ',
        email: 'jane@acme.com',
        groups: ['VIP'],
      })
      .expect(200);
    expect(contacts.update).toHaveBeenCalledWith(
      'u1',
      'c1',
      expect.objectContaining({ name: 'Jane', groups: ['VIP'] }),
    );

    await request(app.getHttpServer())
      .post('/api/contacts')
      .set('Cookie', cookie)
      .send({ name: 'Jane', email: 'jane@acme.com', userId: 'someone-else' })
      .expect(400);
    expect(contacts.create).not.toHaveBeenCalled();
  });

  it('validates template input with readable messages', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/templates')
      .set('Cookie', cookie)
      .send({ name: 'Welcome', subject: '   ' })
      .expect(400);
    expect(res.body.message).toEqual(
      expect.arrayContaining(['Subject is required']),
    );
  });

  it('parses the emails query', async () => {
    emails.list.mockResolvedValue([]);
    await request(app.getHttpServer())
      .get('/api/emails?status=sent&limit=500')
      .set('Cookie', cookie)
      .expect(200);
    expect(emails.list).toHaveBeenCalledWith('u1', {
      status: 'sent',
      limit: 500,
    });

    await request(app.getHttpServer())
      .get('/api/emails?limit=9999')
      .set('Cookie', cookie)
      .expect(400);
  });

  it('passes the send outcome status through (207 partial success)', async () => {
    sendService.send.mockResolvedValue({
      status: 207,
      body: { ok: false, sent: 1, failed: 1, total: 2 },
    });
    const res = await request(app.getHttpServer())
      .post('/api/send')
      .set('Cookie', cookie)
      .send({
        provider: 'graph',
        fromName: 'Aswin',
        fromEmail: 'a@alferix.com',
        to: ['x@a.com', 'y@b.com'],
        subject: 'Hi',
        html: '<p>Hi</p>',
        sendSeparately: true,
        customVariables: { 'Start Date': 'Dec 1' },
      })
      .expect(207);
    expect(res.body.sent).toBe(1);
    expect(sendService.send).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ provider: 'graph', sendSeparately: true }),
    );
  });

  it('rejects bad recipients and unknown providers before sending', async () => {
    const base = {
      provider: 'graph',
      fromEmail: 'a@alferix.com',
      subject: 'Hi',
      html: 'x',
    };
    await request(app.getHttpServer())
      .post('/api/send')
      .set('Cookie', cookie)
      .send({ ...base, to: ['not-an-email'] })
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/send')
      .set('Cookie', cookie)
      .send({ ...base, provider: 'smtp', to: ['x@a.com'] })
      .expect(400);
    expect(sendService.send).not.toHaveBeenCalled();
  });

  it('runs the provider test with 200', async () => {
    mailTest.test.mockResolvedValue({ ok: true, senderAddress: 'n@a.com' });
    await request(app.getHttpServer())
      .post('/api/mail/test')
      .set('Cookie', cookie)
      .send({ provider: 'graph' })
      .expect(200, { ok: true, senderAddress: 'n@a.com' });
  });
});
