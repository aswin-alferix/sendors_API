import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../src/auth/guards/roles.guard';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { MyProfileController } from '../src/users/my-profile.controller';
import { UsersController } from '../src/users/users.controller';
import { UsersService } from '../src/users/users.service';

/** PATCH /api/users/me over HTTP with the real guards and validation pipe. */
describe('Profile dates HTTP (e2e)', () => {
  let app: INestApplication;
  let cookie: string;
  const USER_ID = '65f000000000000000000001';
  const users = {
    findById: jest.fn(),
    listByRole: jest.fn(),
    updateMyProfile: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        JwtModule.register({ secret: 's'.repeat(32) }),
      ],
      controllers: [UsersController, MyProfileController],
      providers: [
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
    const token = await moduleRef.get(JwtService).signAsync({ sub: USER_ID });
    cookie = `sendora_at=${token}`;
  });
  beforeEach(() => {
    users.updateMyProfile.mockImplementation((id: string, dto: object) =>
      Promise.resolve({ id, ...dto }),
    );
  });
  afterEach(() => jest.resetAllMocks());
  afterAll(() => app.close());

  it('requires sign-in', async () => {
    await request(app.getHttpServer())
      .patch('/api/users/me')
      .send({ dateOfBirth: '1998-05-14' })
      .expect(401);
  });

  it('saves for the signed-in user without an admin role check', async () => {
    const res = await request(app.getHttpServer())
      .patch('/api/users/me')
      .set('Cookie', cookie)
      .send({ dateOfBirth: '1998-05-14', dateOfJoining: null })
      .expect(200);
    expect(res.body).toEqual({
      user: { id: USER_ID, dateOfBirth: '1998-05-14', dateOfJoining: null },
    });
    expect(users.updateMyProfile).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        dateOfBirth: '1998-05-14',
        dateOfJoining: null,
      }),
    );
    // No role lookup: any signed-in user may edit their own profile.
    expect(users.findById).not.toHaveBeenCalled();
  });

  it('rejects badly formatted dates', async () => {
    const res = await request(app.getHttpServer())
      .patch('/api/users/me')
      .set('Cookie', cookie)
      .send({ dateOfBirth: '14/05/1998' })
      .expect(400);
    expect(res.body.message).toEqual([
      'Date of birth must be a date like 1998-05-14',
    ]);
    expect(users.updateMyProfile).not.toHaveBeenCalled();
  });

  it('never takes a user id (or anything else) from the body', async () => {
    await request(app.getHttpServer())
      .patch('/api/users/me')
      .set('Cookie', cookie)
      .send({ userId: '65f000000000000000000002', dateOfBirth: '1998-05-14' })
      .expect(400);
    expect(users.updateMyProfile).not.toHaveBeenCalled();
  });
});
