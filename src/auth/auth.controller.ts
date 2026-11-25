import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { NodeEnv, type EnvironmentVariables } from '../config/env.validation';
import { AuthService } from './auth.service';
import type { ClientMeta, RequestUser } from './auth.types';
import {
  clearSessionCookies,
  readCookie,
  REFRESH_COOKIE,
  setSessionCookies,
} from './cookies';
import { CurrentUser } from './decorators/current-user.decorator';
import { Public } from './decorators/public.decorator';
import { LoginDto } from './dto/login.dto';
import { MsalLoginDto } from './dto/msal-login.dto';
import { RegisterDto } from './dto/register.dto';

const STRICT = { default: { limit: 10, ttl: 60_000 } };

@Controller('auth')
export class AuthController {
  private readonly secureCookies: boolean;

  constructor(
    private readonly auth: AuthService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.secureCookies =
      config.get('NODE_ENV', { infer: true }) === NodeEnv.Production;
  }

  @Public()
  @Throttle(STRICT)
  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { user, session } = await this.auth.register(dto, clientMeta(req));
    setSessionCookies(res, session, this.secureCookies);
    return { user };
  }

  @Public()
  @Throttle(STRICT)
  @HttpCode(200)
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { user, session } = await this.auth.login(dto, clientMeta(req));
    setSessionCookies(res, session, this.secureCookies);
    return { user };
  }

  /** Microsoft sign-in: the browser signs in with MSAL and sends the ID token here. */
  @Public()
  @Throttle(STRICT)
  @HttpCode(200)
  @Post('msal-login')
  async msalLogin(
    @Body() dto: MsalLoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { user, session } = await this.auth.msalLogin(
      dto.idToken,
      clientMeta(req),
    );
    setSessionCookies(res, session, this.secureCookies);
    return { user };
  }

  @Public()
  @HttpCode(200)
  @Post('refresh')
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    try {
      const { user, session } = await this.auth.refresh(
        readCookie(req, REFRESH_COOKIE),
        clientMeta(req),
      );
      setSessionCookies(res, session, this.secureCookies);
      return { user };
    } catch (err) {
      clearSessionCookies(res, this.secureCookies);
      throw err;
    }
  }

  @Public()
  @HttpCode(204)
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(readCookie(req, REFRESH_COOKIE));
    clearSessionCookies(res, this.secureCookies);
  }

  @Get('me')
  async me(@CurrentUser() user: RequestUser) {
    return { user: await this.auth.me(user.id) };
  }
}

export function clientMeta(req: Request): ClientMeta {
  return { userAgent: req.get('user-agent'), ip: req.ip };
}
