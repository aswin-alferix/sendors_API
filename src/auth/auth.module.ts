import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import type { EnvironmentVariables } from '../config/env.validation';
import { UsersModule } from '../users/users.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { MicrosoftController } from './microsoft/microsoft.controller';
import { MicrosoftOAuthService } from './microsoft/microsoft-oauth.service';
import { MsalTokenService } from './msal/msal-token.service';
import { Session, SessionSchema } from './sessions/session.schema';
import { SessionsService } from './sessions/sessions.service';

@Module({
  imports: [
    UsersModule,
    MongooseModule.forFeature([{ name: Session.name, schema: SessionSchema }]),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => ({
        secret: config.get('JWT_ACCESS_SECRET', { infer: true }),
        signOptions: { algorithm: 'HS256', issuer: 'sendora-api' },
        verifyOptions: { algorithms: ['HS256'], issuer: 'sendora-api' },
      }),
    }),
  ],
  controllers: [AuthController, MicrosoftController],
  providers: [
    AuthService,
    SessionsService,
    MicrosoftOAuthService,
    MsalTokenService,
    // Order matters: authenticate first, then check roles.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  /** MicrosoftOAuthService.getAccessToken() is used by the sending pipeline. */
  exports: [MicrosoftOAuthService],
})
export class AuthModule {}
