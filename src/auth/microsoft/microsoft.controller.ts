import {
  Controller,
  Delete,
  Get,
  Logger,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  frontendOrigins,
  NodeEnv,
  type EnvironmentVariables,
} from '../../config/env.validation';
import { clientMeta } from '../auth.controller';
import { AuthService } from '../auth.service';
import type { RequestUser } from '../auth.types';
import {
  baseCookieOptions,
  MS_STATE_COOKIE,
  MS_STATE_COOKIE_PATH,
  readCookie,
  setSessionCookies,
} from '../cookies';
import { CurrentUser } from '../decorators/current-user.decorator';
import { Public } from '../decorators/public.decorator';
import {
  MicrosoftAuthError,
  MicrosoftFlowMode,
  MicrosoftOAuthService,
  sanitizeReturnTo,
} from './microsoft-oauth.service';

/**
 * Browser-navigated endpoints (full-page redirects, not fetch calls):
 *   /auth/microsoft/login    – sign in or sign up with Microsoft
 *   /auth/microsoft/connect  – link a mailbox to the signed-in account
 *   /auth/microsoft/callback – redirect target registered in Entra
 */
@Controller('auth/microsoft')
export class MicrosoftController {
  private readonly logger = new Logger(MicrosoftController.name);
  private readonly secureCookies: boolean;
  private readonly frontendUrl: string;

  constructor(
    private readonly oauth: MicrosoftOAuthService,
    private readonly auth: AuthService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.secureCookies =
      config.get('NODE_ENV', { infer: true }) === NodeEnv.Production;
    this.frontendUrl = frontendOrigins(
      config.get('FRONTEND_URL', { infer: true }),
    )[0];
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('login')
  login(@Query('returnTo') returnTo: unknown, @Res() res: Response) {
    this.start(res, 'login', sanitizeReturnTo(returnTo, '/'));
  }

  @Get('connect')
  connect(
    @Query('returnTo') returnTo: unknown,
    @CurrentUser() user: RequestUser,
    @Res() res: Response,
  ) {
    this.start(
      res,
      'connect',
      sanitizeReturnTo(returnTo, '/settings'),
      user.id,
    );
  }

  @Public()
  @Get('callback')
  async callback(
    @Query() query: { code?: string; state?: string; error?: string },
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const stateCookie = readCookie(req, MS_STATE_COOKIE);
    res.clearCookie(MS_STATE_COOKIE, {
      ...baseCookieOptions(this.secureCookies),
      path: MS_STATE_COOKIE_PATH,
    });

    try {
      const result = await this.oauth.handleCallback(query, stateCookie);
      const auth = await this.auth.completeMicrosoft(result, clientMeta(req));
      if (auth) setSessionCookies(res, auth.session, this.secureCookies);
      const target = new URL(result.returnTo, this.frontendUrl);
      if (result.mode === 'connect')
        target.searchParams.set('mailbox', 'connected');
      res.redirect(target.toString());
    } catch (err) {
      if (!(err instanceof MicrosoftAuthError)) {
        this.logger.error(
          'Microsoft callback failed',
          err instanceof Error ? err.stack : String(err),
        );
      }
      const code =
        err instanceof MicrosoftAuthError ? err.code : 'server_error';
      const state = this.oauth.peekState(stateCookie);
      const path =
        state?.m === 'connect'
          ? sanitizeReturnTo(state.r, '/settings')
          : '/login';
      const target = new URL(path, this.frontendUrl);
      target.searchParams.set('ms_error', code);
      res.redirect(target.toString());
    }
  }

  @Delete()
  async disconnect(@CurrentUser() user: RequestUser) {
    return { user: await this.auth.disconnectMicrosoft(user.id) };
  }

  private start(
    res: Response,
    mode: MicrosoftFlowMode,
    returnTo: string,
    userId?: string,
  ) {
    if (!this.oauth.isConfigured) {
      const target = new URL(
        mode === 'login' ? '/login' : returnTo,
        this.frontendUrl,
      );
      target.searchParams.set('ms_error', 'not_configured');
      return res.redirect(target.toString());
    }
    const { url, stateCookie } = this.oauth.createAuthorization(
      mode,
      returnTo,
      userId,
    );
    res.cookie(MS_STATE_COOKIE, stateCookie, {
      ...baseCookieOptions(this.secureCookies),
      path: MS_STATE_COOKIE_PATH,
      maxAge: 10 * 60 * 1000,
    });
    res.redirect(url);
  }
}
