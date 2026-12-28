import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../src/auth/guards/roles.guard';
import { UsersController } from '../src/users/users.controller';
import { UsersService } from '../src/users/users.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ContactsController } from '../src/contacts/contacts.controller';
import { ContactsService } from '../src/contacts/contacts.service';
import { EmailsController } from '../src/emails/emails.controller';
import { EmailsService } from '../src/emails/emails.service';
import { MailCredentialsService } from '../src/emails/mail-credentials.service';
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
    importRows: jest.fn(),
    exportAll: jest.fn(),
    shareCopies: jest.fn(),
    getLists: jest.fn(),
    deleteRole: jest.fn(),
    renameGroup: jest.fn(),
    bulkGroup: jest.fn(),
  };
  const users = { findById: jest.fn(), listByRole: jest.fn() };
  const templates = { list: jest.fn(), create: jest.fn() };
  const emails = { list: jest.fn(), get: jest.fn() };
  const sendService = { send: jest.fn() };
  const mailTest = { test: jest.fn() };
  const credentials = {
    status: jest.fn(),
    save: jest.fn(),
    remove: jest.fn(),
    apiKey: jest.fn(),
  };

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
      controllers: [
        ContactsController,
        TemplatesController,
        EmailsController,
        UsersController,
      ],
      providers: [
        { provide: ContactsService, useValue: contacts },
        { provide: TemplatesService, useValue: templates },
        { provide: EmailsService, useValue: emails },
        { provide: SendService, useValue: sendService },
        { provide: MailTestService, useValue: mailTest },
        { provide: MailCredentialsService, useValue: credentials },
        { provide: UsersService, useValue: users },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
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

  beforeEach(() => {
    // Signed-in user is an admin unless a test says otherwise.
    users.findById.mockImplementation((id: string) =>
      Promise.resolve(
        id === 'u1'
          ? { id: 'u1', role: 'admin' }
          : id === '65f000000000000000000002'
            ? { id, role: 'admin', name: 'Priya', email: 'priya@alferix.com' }
            : null,
      ),
    );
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
      // Microsoft 365 token from the browser's MSAL sign-in.
      .set('X-Graph-Token', 'browser-token')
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
      'browser-token',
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

  it('returns 403 for signed-in users without the admin role', async () => {
    users.findById.mockResolvedValue({ id: 'u1', role: 'member' });
    await request(app.getHttpServer())
      .get('/api/contacts')
      .set('Cookie', cookie)
      .expect(403);
    expect(contacts.list).not.toHaveBeenCalled();
  });

  it('lists other admins for sharing (names and emails only)', async () => {
    users.listByRole.mockResolvedValue([
      { id: 'a2', name: 'Priya', email: 'priya@alferix.com', role: 'admin' },
    ]);
    const res = await request(app.getHttpServer())
      .get('/api/users/admins')
      .set('Cookie', cookie)
      .expect(200);
    expect(res.body).toEqual({
      items: [{ id: 'a2', name: 'Priya', email: 'priya@alferix.com' }],
    });
    expect(users.listByRole).toHaveBeenCalledWith('admin', 'u1');
  });

  it('shares copies with another admin', async () => {
    contacts.shareCopies.mockResolvedValue({
      copied: 2,
      skipped: 1,
      notFound: 0,
    });
    const res = await request(app.getHttpServer())
      .post('/api/contacts/share')
      .set('Cookie', cookie)
      .send({
        contactIds: ['c1', 'c2', 'c3'],
        recipientUserId: '65f000000000000000000002',
      })
      .expect(201);
    expect(res.body).toEqual({
      copied: 2,
      skipped: 1,
      notFound: 0,
      recipient: { name: 'Priya', email: 'priya@alferix.com' },
    });
    expect(contacts.shareCopies).toHaveBeenCalledWith(
      'u1',
      '65f000000000000000000002',
      ['c1', 'c2', 'c3'],
    );
  });

  it('refuses sharing with unknown users or nobody selected', async () => {
    await request(app.getHttpServer())
      .post('/api/contacts/share')
      .set('Cookie', cookie)
      .send({ contactIds: ['c1'], recipientUserId: '65f000000000000000000009' })
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/contacts/share')
      .set('Cookie', cookie)
      .send({ contactIds: [], recipientUserId: '65f000000000000000000002' })
      .expect(400);
    expect(contacts.shareCopies).not.toHaveBeenCalled();
  });

  it('imports an uploaded CSV and reports bad rows', async () => {
    contacts.importRows.mockResolvedValue({
      created: 1,
      updated: 0,
      skipped: 0,
    });
    const res = await request(app.getHttpServer())
      .post('/api/contacts/import?mode=update')
      .set('Cookie', cookie)
      .attach(
        'file',
        Buffer.from('Name,Email\nJane,jane@x.com\nBad,nope\n'),
        'c.csv',
      )
      .expect(201);
    expect(res.body).toEqual({
      created: 1,
      updated: 0,
      skipped: 0,
      invalid: [{ row: 3, reason: 'Invalid email "nope"' }],
    });
    expect(contacts.importRows).toHaveBeenCalledWith(
      'u1',
      [expect.objectContaining({ email: 'jane@x.com', name: 'Jane' })],
      'update',
    );
  });

  it('exports contacts as a downloadable Excel file', async () => {
    contacts.exportAll.mockResolvedValue([
      { name: 'Jane', email: 'jane@x.com', company: '', role: '', groups: [] },
    ]);
    const res = await request(app.getHttpServer())
      .get('/api/contacts/export?format=xlsx')
      .set('Cookie', cookie)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(res.headers['content-disposition']).toMatch(
      /attachment; filename="sendora-contacts-\d{4}-\d{2}-\d{2}\.xlsx"/,
    );
    // .xlsx files are zip archives
    expect((res.body as Buffer).subarray(0, 2).toString()).toBe('PK');
  });

  it('serves role/group lists and saves group and role changes', async () => {
    const server = app.getHttpServer();
    contacts.getLists.mockResolvedValue({ roles: ['Others'], groups: [] });
    await request(server)
      .get('/api/contacts/lists')
      .set('Cookie', cookie)
      .expect(200, { roles: ['Others'], groups: [] });

    contacts.bulkGroup.mockResolvedValue({ updated: 2 });
    await request(server)
      .post('/api/contacts/bulk-groups')
      .set('Cookie', cookie)
      .send({ ids: ['a', 'b'], group: ' VIP ', action: 'add' })
      .expect(200, { updated: 2 });
    expect(contacts.bulkGroup).toHaveBeenCalledWith(
      'u1',
      ['a', 'b'],
      'VIP',
      'add',
    );
    await request(server)
      .post('/api/contacts/bulk-groups')
      .set('Cookie', cookie)
      .send({ ids: [], group: 'VIP', action: 'move' })
      .expect(400);

    contacts.renameGroup.mockResolvedValue({ roles: [], groups: ['B'] });
    await request(server)
      .post('/api/contacts/groups/rename')
      .set('Cookie', cookie)
      .send({ from: 'A', to: 'B' })
      .expect(200);
    contacts.deleteRole.mockResolvedValue({ roles: [], groups: [] });
    await request(server)
      .post('/api/contacts/roles/delete')
      .set('Cookie', cookie)
      .send({ name: 'Vendor' })
      .expect(200);
    expect(contacts.deleteRole).toHaveBeenCalledWith('u1', 'Vendor');
  });

  it('returns one sent email by id', async () => {
    emails.get.mockResolvedValue({ id: 'e1', subject: 'Hi' });
    await request(app.getHttpServer())
      .get('/api/emails/e1')
      .set('Cookie', cookie)
      .expect(200, { id: 'e1', subject: 'Hi' });
    expect(emails.get).toHaveBeenCalledWith('u1', 'e1');
  });

  it('saves provider keys on the server and tests the saved key', async () => {
    const server = app.getHttpServer();
    credentials.save.mockResolvedValue({
      resend: { saved: true, hint: '1234' },
    });
    await request(server)
      .post('/api/mail/credentials')
      .set('Cookie', cookie)
      .send({ provider: 'resend', apiKey: 're_12345678' })
      .expect(200);
    expect(credentials.save).toHaveBeenCalledWith(
      'u1',
      'resend',
      're_12345678',
    );
    await request(server)
      .post('/api/mail/credentials')
      .set('Cookie', cookie)
      .send({ provider: 'ses', apiKey: 'whatever-long' })
      .expect(400);

    credentials.apiKey.mockResolvedValue('re_saved');
    mailTest.test.mockResolvedValue({ ok: true });
    await request(server)
      .post('/api/mail/test')
      .set('Cookie', cookie)
      .send({ provider: 'resend' })
      .expect(200);
    expect(mailTest.test).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: 're_saved' }),
      'u1',
      undefined,
    );
  });
});
