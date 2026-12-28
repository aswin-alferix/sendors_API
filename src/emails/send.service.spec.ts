import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { MicrosoftAuthError } from '../auth/microsoft/microsoft-oauth.service';
import { SendService } from './send.service';
import type { SendEmailDto } from './dto/email.dto';

function makeDto(overrides: Partial<SendEmailDto> = {}): SendEmailDto {
  return Object.assign(
    {
      provider: 'graph',
      fromName: 'Aswin',
      fromEmail: 'ignored@example.com',
      to: ['Jane@Acme.com'],
      subject: 'Hi [Name]',
      html: '<p>Hello [Name] at [Company], starts [Start Date]</p>',
      limit: undefined,
    },
    overrides,
  );
}

describe('SendService', () => {
  const contacts = {
    findByEmails: jest.fn(),
    recordEmailed: jest.fn(),
  };
  const signatures = { defaultContent: jest.fn() };
  const emails = { log: jest.fn() };
  const sender = { send: jest.fn() };
  const files = { getMany: jest.fn() };
  const credentials = { apiKey: jest.fn() };
  // The signed-in user's own Microsoft 365 mailbox.
  const microsoft = {
    getMailbox: jest.fn(),
    mailboxFromBrowserToken: jest.fn(),
  };
  let service: SendService;

  beforeEach(() => {
    jest.resetAllMocks();
    microsoft.getMailbox.mockResolvedValue({
      email: 'aswin@alferix.com',
      accessToken: 'user-token',
    });
    // Stored with different capitalisation than the recipient typed.
    contacts.findByEmails.mockResolvedValue([
      {
        name: 'Jane Doe',
        role: 'Contractor',
        company: 'Acme',
        email: 'jane@acme.com',
      },
    ]);
    signatures.defaultContent.mockResolvedValue('');
    sender.send.mockResolvedValue({ ok: true, status: 202 });
    files.getMany.mockResolvedValue([]);
    service = new SendService(
      contacts as any,
      signatures as any,
      emails as any,
      sender as any,
      microsoft as any,
      files as any,
      credentials as any,
    );
  });

  it('sends with the token from the browser (SPA sign-in) when one is given', async () => {
    microsoft.mailboxFromBrowserToken.mockResolvedValue({
      email: 'aswin@alferix.com',
      accessToken: 'browser-token',
    });
    const out = await service.send('u1', makeDto(), 'browser-token');

    expect(out.status).toBe(200);
    expect(microsoft.mailboxFromBrowserToken).toHaveBeenCalledWith(
      'u1',
      'browser-token',
    );
    expect(microsoft.getMailbox).not.toHaveBeenCalled();
    const [, email, creds] = sender.send.mock.calls[0];
    expect(email.fromEmail).toBe('aswin@alferix.com');
    expect(creds.graphAccessToken).toBe('browser-token');
  });

  it("refuses a browser token for someone else's mailbox (403), and logs it as failed", async () => {
    microsoft.mailboxFromBrowserToken.mockRejectedValue(
      new MicrosoftAuthError('wrong_account'),
    );
    await expect(
      service.send('u1', makeDto(), 'other-token'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(sender.send).not.toHaveBeenCalled();
    expect(emails.log).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed' }),
    );
  });

  it('answers 409 (not 401) when the browser token has expired', async () => {
    microsoft.mailboxFromBrowserToken.mockRejectedValue(
      new MicrosoftAuthError('reconnect_required'),
    );
    await expect(
      service.send('u1', makeDto(), 'old-token'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('personalises from contacts and sends from the signed-in user’s own mailbox', async () => {
    const out = await service.send(
      'u1',
      makeDto({ customVariables: { 'Start Date': 'Dec 1' } }),
    );

    expect(out).toEqual({ status: 200, body: { ok: true, id: undefined } });
    const [provider, email, creds] = sender.send.mock.calls[0];
    expect(provider).toBe('graph');
    expect(microsoft.getMailbox).toHaveBeenCalledWith('u1');
    // Not the address in the request: the user's own mailbox and token.
    expect(email.fromEmail).toBe('aswin@alferix.com');
    expect(creds.graphAccessToken).toBe('user-token');
    expect(email.subject).toBe('Hi Jane Doe');
    expect(email.html).toContain('Hello Jane Doe at Acme, starts Dec 1');
    expect(emails.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        status: 'sent',
        fromEmail: 'aswin@alferix.com',
        to: ['Jane@Acme.com'],
      }),
    );
    expect(contacts.recordEmailed).toHaveBeenCalledWith('u1', [
      'Jane@Acme.com',
    ]);
  });

  it('send-separately returns 207 with per-recipient failures', async () => {
    sender.send
      .mockResolvedValueOnce({ ok: true, status: 202 })
      .mockResolvedValueOnce({ ok: false, status: 400, error: 'Bad mailbox' });

    const out = await service.send(
      'u1',
      makeDto({ to: ['a@x.com', 'b@x.com'], sendSeparately: true }),
    );

    expect(out.status).toBe(207);
    expect(out.body).toEqual({
      ok: false,
      sent: 1,
      failed: 1,
      total: 2,
      failures: [{ email: 'b@x.com', error: 'Bad mailbox' }],
    });
    expect(emails.log).toHaveBeenCalledTimes(2);
    expect(contacts.recordEmailed).toHaveBeenCalledWith('u1', ['a@x.com']);
  });

  it('send-separately returns 502 when every recipient fails', async () => {
    sender.send.mockResolvedValue({ ok: false, status: 500, error: 'down' });
    const out = await service.send(
      'u1',
      makeDto({ to: ['a@x.com', 'b@x.com'], sendSeparately: true }),
    );
    expect(out.status).toBe(502);
  });

  it('single send failure returns the provider status and message', async () => {
    sender.send.mockResolvedValue({
      ok: false,
      status: 403,
      error: 'ErrorAccessDenied: no Mail.Send',
    });
    const out = await service.send('u1', makeDto());
    expect(out).toEqual({
      status: 403,
      body: {
        statusCode: 403,
        error: 'ErrorAccessDenied: no Mail.Send',
        message: 'ErrorAccessDenied: no Mail.Send',
      },
    });
    expect(contacts.recordEmailed).not.toHaveBeenCalled();
  });

  it('refuses Microsoft 365 until the user connects their own mailbox', async () => {
    microsoft.getMailbox.mockRejectedValue(
      new MicrosoftAuthError('mailbox_not_connected'),
    );
    await expect(service.send('u1', makeDto())).rejects.toThrow(
      /permission to send from your mailbox/,
    );
    microsoft.getMailbox.mockRejectedValue(
      new MicrosoftAuthError('reconnect_required'),
    );
    await expect(service.send('u1', makeDto())).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('refuses scheduling with Microsoft 365 and past schedule times', async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    await expect(
      service.send('u1', makeDto({ scheduledAt: future })),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.send(
        'u1',
        makeDto({ provider: 'resend', scheduledAt: '2000-01-01T00:00:00Z' }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('uses the API key saved on the server when the request has none', async () => {
    credentials.apiKey.mockResolvedValue('re_saved_key');
    await service.send('u1', makeDto({ provider: 'resend' }));
    expect(credentials.apiKey).toHaveBeenCalledWith('u1', 'resend');
    expect(sender.send.mock.calls[0][2].apiKey).toBe('re_saved_key');
  });

  it('logs rejected sends as failed so they are counted', async () => {
    microsoft.getMailbox.mockRejectedValue(
      new MicrosoftAuthError('mailbox_not_connected'),
    );
    await expect(
      service.send(
        'u1',
        makeDto({ to: ['a@x.com', 'b@x.com'], sendSeparately: true }),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(emails.log).toHaveBeenCalledTimes(2);
    expect(emails.log).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        to: ['a@x.com'],
        error: expect.stringMatching(/./),
      }),
    );
  });

  it('logs a provider that throws as a single failed email', async () => {
    sender.send.mockRejectedValue(new Error('socket hang up'));
    const out = await service.send('u1', makeDto({ provider: 'resend' }));
    expect(out.status).toBe(502);
    expect(emails.log).toHaveBeenCalledTimes(1);
    expect(emails.log).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', error: 'socket hang up' }),
    );
  });

  it('appends the default signature and ignores non-string custom variables', async () => {
    signatures.defaultContent.mockResolvedValue('<p>Regards</p>');
    await service.send(
      'u1',
      makeDto({
        provider: 'resend',
        fromEmail: 'me@x.com',
        customVariables: { 'Start Date': 5 as unknown as string },
      }),
    );
    const [, email, creds] = sender.send.mock.calls[0];
    expect(email.fromEmail).toBe('me@x.com');
    expect(email.html).toContain('Regards');
    expect(email.html).toContain('[Start Date]');
    expect(creds).toEqual(expect.objectContaining({ apiKey: undefined }));
  });

  describe('attachments', () => {
    const IMG = '11111111-2222-4333-8444-555555555555';
    const PDF = '66666666-7777-4888-8999-aaaaaaaaaaaa';
    const file = (id: string, contentType: string, bytes = 10) => ({
      id,
      filename: id === IMG ? 'logo.png' : 'brochure.pdf',
      contentType,
      size: bytes,
      url: `/api/files/${id}`,
      data: Buffer.alloc(bytes, 1),
    });

    it('attaches chosen files and sends body images inline as cid:', async () => {
      files.getMany.mockResolvedValue([
        file(IMG, 'image/png'),
        file(PDF, 'application/pdf'),
      ]);
      await service.send(
        'u1',
        makeDto({
          html: `<p>Hi</p><img src="http://localhost:3000/api/files/${IMG}">`,
          attachmentIds: [PDF],
        }),
      );
      expect(files.getMany).toHaveBeenCalledWith('u1', [PDF, IMG]);
      const [, email] = sender.send.mock.calls[0];
      expect(email.html).toContain(`src="cid:${IMG}"`);
      expect(email.attachments).toEqual([
        expect.objectContaining({ filename: 'brochure.pdf' }),
        expect.objectContaining({ filename: 'logo.png', contentId: IMG }),
      ]);
      expect(email.attachments[0].contentId).toBeUndefined();
      // History keeps the app URL so it still renders in Sendora.
      expect(emails.log.mock.calls[0][0].body).toContain(`/api/files/${IMG}`);
    });

    it('rejects a missing attachment and oversized totals for Microsoft 365', async () => {
      await expect(
        service.send('u1', makeDto({ attachmentIds: [PDF] })),
      ).rejects.toBeInstanceOf(BadRequestException);

      files.getMany.mockResolvedValue([
        file(PDF, 'application/pdf', 4 * 1024 * 1024),
      ]);
      await expect(
        service.send('u1', makeDto({ attachmentIds: [PDF] })),
      ).rejects.toThrow(/Microsoft 365 allows 3.0 MB/);
      expect(sender.send).not.toHaveBeenCalled();
      expect(emails.log).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: 'failed',
          error: expect.stringMatching(/Microsoft 365 allows 3.0 MB/),
        }),
      );
    });
  });
});
