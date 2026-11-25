import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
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
  const graph = { config: { senderAddress: 'noreply@alferix.com' } as unknown };
  let service: SendService;

  beforeEach(() => {
    jest.resetAllMocks();
    graph.config = { senderAddress: 'noreply@alferix.com' };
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
    service = new SendService(
      contacts as any,
      signatures as any,
      emails as any,
      sender as any,
      graph as any,
    );
  });

  it('personalises from contacts matched case-insensitively and sends from the Graph mailbox', async () => {
    const out = await service.send(
      'u1',
      makeDto({ customVariables: { 'Start Date': 'Dec 1' } }),
    );

    expect(out).toEqual({ status: 200, body: { ok: true, id: undefined } });
    const [provider, email] = sender.send.mock.calls[0];
    expect(provider).toBe('graph');
    expect(email.fromEmail).toBe('noreply@alferix.com');
    expect(email.subject).toBe('Hi Jane Doe');
    expect(email.html).toContain('Hello Jane Doe at Acme, starts Dec 1');
    expect(emails.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        status: 'sent',
        fromEmail: 'noreply@alferix.com',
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

  it('refuses Microsoft 365 when the server is not configured', async () => {
    graph.config = null;
    await expect(service.send('u1', makeDto())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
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
});
