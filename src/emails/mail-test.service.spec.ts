import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { MicrosoftAuthError } from '../auth/microsoft/microsoft-oauth.service';
import { MailTestService } from './mail-test.service';

describe('MailTestService (Microsoft 365)', () => {
  const microsoft = {
    getMailbox: jest.fn(),
    mailboxFromBrowserToken: jest.fn(),
  };
  const service = new MailTestService(microsoft as any);

  beforeEach(() => jest.resetAllMocks());

  it('reports the signed-in user’s own mailbox as the sender', async () => {
    microsoft.getMailbox.mockResolvedValue({
      email: 'aswin@alferix.com',
      accessToken: 't',
    });
    await expect(service.test({ provider: 'graph' }, 'u1')).resolves.toEqual({
      ok: true,
      senderAddress: 'aswin@alferix.com',
    });
    expect(microsoft.getMailbox).toHaveBeenCalledWith('u1');
  });

  it('asks the user to connect or reconnect their mailbox', async () => {
    microsoft.getMailbox.mockRejectedValueOnce(
      new MicrosoftAuthError('mailbox_not_connected'),
    );
    await expect(
      service.test({ provider: 'graph' }, 'u1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    microsoft.getMailbox.mockRejectedValueOnce(
      new MicrosoftAuthError('reconnect_required'),
    );
    await expect(
      service.test({ provider: 'graph' }, 'u1'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('checks the token from the browser (SPA sign-in) when one is given', async () => {
    microsoft.mailboxFromBrowserToken.mockResolvedValue({
      email: 'aswin@alferix.com',
      accessToken: 'bt',
    });
    await expect(
      service.test({ provider: 'graph' }, 'u1', 'bt'),
    ).resolves.toEqual({ ok: true, senderAddress: 'aswin@alferix.com' });
    expect(microsoft.mailboxFromBrowserToken).toHaveBeenCalledWith('u1', 'bt');
    expect(microsoft.getMailbox).not.toHaveBeenCalled();
  });

  it('maps browser-token problems to 409 and 403 (never 401)', async () => {
    microsoft.mailboxFromBrowserToken.mockRejectedValueOnce(
      new MicrosoftAuthError('reconnect_required'),
    );
    await expect(
      service.test({ provider: 'graph' }, 'u1', 'bt'),
    ).rejects.toBeInstanceOf(ConflictException);
    microsoft.mailboxFromBrowserToken.mockRejectedValueOnce(
      new MicrosoftAuthError('wrong_account'),
    );
    await expect(
      service.test({ provider: 'graph' }, 'u1', 'bt'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
