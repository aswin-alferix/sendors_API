import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { MicrosoftController } from '../src/auth/microsoft/microsoft.controller';
import { MicrosoftOAuthService } from '../src/auth/microsoft/microsoft-oauth.service';
import { CommonModule } from '../src/common/common.module';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';

/**
 * HTTP-level wiring: global guard, cookies, validation and error shape.
 * Persistence is mocked, so no database is needed.
 */
describe('Auth HTTP (e2e)', () => {
  let app: INestApplication;
  let jwt: JwtService;
  const authService = {
    login: jest.fn(),
    register: jest.fn(),
    me: jest.fn(),
    logout: jest.fn(),
    refresh: jest.fn(),
  };
  const session = {
    accessToken: 'x',
    accessTtlSeconds: 900,
    refreshToken: 'rt',
    refreshExpiresAt: new Date(Date.now() + 1e7),
  };

  beforeAll(async () => {
    process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    process.env.FRONTEND_URL = 'http://localhost:3000';
    process.env.MS_TENANT_ID = 'common';
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        CommonModule,
        JwtModule.register({
          secret: 's'.repeat(32),
          signOptions: { issuer: 'sendora-api' },
          verifyOptions: { issuer: 'sendora-api' },
        }),
      ],
      controllers: [AuthController, MicrosoftController],
      providers: [
        { provide: AuthService, useValue: authService },
        MicrosoftOAuthService,
        { provide: 'UsersService', useValue: {} },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    })
      .overrideProvider(MicrosoftOAuthService)
      .useValue({ isConfigured: false })
      .compile();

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
    jwt = moduleRef.get(JwtService);
  });

  afterAll(() => app.close());

  it('rejects unauthenticated requests to protected routes', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/auth/me')
      .expect(401);
    expect(res.body).toMatchObject({ statusCode: 401, error: 'Unauthorized' });
  });

  it('accepts a valid access cookie', async () => {
    authService.me.mockResolvedValue({ id: 'u1', email: 'a@x.com' });
    const token = await jwt.signAsync({ sub: 'u1' });
    const res = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Cookie', `sendora_at=${token}`)
      .expect(200);
    expect(res.body.user.id).toBe('u1');
    expect(authService.me).toHaveBeenCalledWith('u1');
  });

  it('rejects a token signed with another secret', async () => {
    const forged = await new JwtService({ secret: 'z'.repeat(32) }).signAsync(
      { sub: 'u1' },
      { issuer: 'sendora-api' },
    );
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Cookie', `sendora_at=${forged}`)
      .expect(401);
  });

  it('validates login input', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: 'nope', password: '' })
      .expect(400);
    expect(res.body.message).toEqual(
      expect.arrayContaining(['Enter a valid email address']),
    );
    expect(authService.login).not.toHaveBeenCalled();
  });

  it('rejects unexpected fields', async () => {
    await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({
        name: 'A',
        email: 'a@x.com',
        password: 'password1',
        isAdmin: true,
      })
      .expect(400);
  });

  it('sets httpOnly session cookies on login', async () => {
    authService.login.mockResolvedValue({ user: { id: 'u1' }, session });
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: 'A@X.com ', password: 'password1' })
      .expect(200);
    expect(authService.login).toHaveBeenCalledWith(
      { email: 'a@x.com', password: 'password1' },
      expect.any(Object),
    );
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    expect(cookies.find((c) => c.startsWith('sendora_at='))).toMatch(
      /HttpOnly/,
    );
    expect(cookies.find((c) => c.startsWith('sendora_rt='))).toMatch(
      /Path=\/api\/auth/,
    );
    expect(res.body).toEqual({ user: { id: 'u1' } });
  });

  it('redirects back with an error when Microsoft is not configured', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/auth/microsoft/login')
      .expect(302);
    expect(res.headers.location).toBe(
      'http://localhost:3000/login?ms_error=not_configured',
    );
  });
});
