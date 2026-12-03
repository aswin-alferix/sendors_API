import {
  BadRequestException,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  GRAPH_NOT_CONFIGURED,
  GraphMailService,
} from '../mail/graph-mail.service';
import type { ProviderCredentialsDto } from './dto/email.dto';

/** "Test Connection" in Settings → Mail: checks credentials without sending. */
@Injectable()
export class MailTestService {
  constructor(private readonly graph: GraphMailService) {}

  async test(dto: ProviderCredentialsDto): Promise<Record<string, unknown>> {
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
        const cfg = this.graph.config;
        if (!cfg) throw new BadRequestException(GRAPH_NOT_CONFIGURED);
        try {
          await this.graph.getToken();
        } catch (err) {
          throw new UnauthorizedException(
            err instanceof Error
              ? err.message
              : 'Microsoft token request failed',
          );
        }
        return { ok: true, senderAddress: cfg.senderAddress };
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
