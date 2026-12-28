import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  MicrosoftAuthError,
  MicrosoftOAuthService,
} from '../auth/microsoft/microsoft-oauth.service';
import {
  MAILBOX_NOT_CONNECTED,
  MAILBOX_RECONNECT_REQUIRED,
  MAILBOX_TOKEN_EXPIRED,
  MAILBOX_WRONG_ACCOUNT,
} from '../mail/graph-mail.service';
import type { ProviderCredentialsDto } from './dto/email.dto';

/** "Test Connection" in Settings → Mail: checks credentials without sending. */
@Injectable()
export class MailTestService {
  constructor(private readonly microsoft: MicrosoftOAuthService) {}

  async test(
    dto: ProviderCredentialsDto,
    userId: string,
    graphToken?: string,
  ): Promise<Record<string, unknown>> {
    switch (dto.provider) {
      case 'resend':
        return checkKey('Resend', 'https://api.resend.com/domains', dto.apiKey);
      case 'sendgrid':
        return checkKey(
          'SendGrid',
          'https://api.sendgrid.com/v3/scopes',
          dto.apiKey,
        );
      case 'graph': {
        // Checks the signed-in user's own mailbox; that's where mail is sent from.
        try {
          const mailbox = graphToken
            ? await this.microsoft.mailboxFromBrowserToken(userId, graphToken)
            : await this.microsoft.getMailbox(userId);
          return { ok: true, senderAddress: mailbox.email };
        } catch (err) {
          if (err instanceof MicrosoftAuthError) {
            if (err.code === 'mailbox_not_connected') {
              throw new BadRequestException(MAILBOX_NOT_CONNECTED);
            }
            // 409, not 401: a 401 would make the app sign the user out of Sendora.
            if (err.code === 'reconnect_required') {
              if (graphToken)
                throw new ConflictException(MAILBOX_TOKEN_EXPIRED);
              throw new UnauthorizedException(MAILBOX_RECONNECT_REQUIRED);
            }
            if (err.code === 'wrong_account') {
              throw new ForbiddenException(MAILBOX_WRONG_ACCOUNT);
            }
            throw new HttpException(
              "Couldn't reach Microsoft 365. Try again.",
              502,
            );
          }
          throw err;
        }
      }
      case 'ses':
        // Sending through SES isn't built yet, so don't report a passing test.
        throw new HttpException(
          "AWS SES isn't available yet. Use Microsoft 365, Resend or SendGrid.",
          501,
        );
    }
  }
}

async function checkKey(
  name: string,
  url: string,
  apiKey: string | undefined,
): Promise<Record<string, unknown>> {
  if (!apiKey) throw new BadRequestException('API key is required');
  let r: Response;
  try {
    r = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HttpException(`Couldn't reach ${name}`, 502);
  }
  if (r.status === 401) {
    throw new UnauthorizedException(`Invalid ${name} API key`);
  }
  if (!r.ok) throw new HttpException(`${name} API returned ${r.status}`, 502);
  return { ok: true };
}
