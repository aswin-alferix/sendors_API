import { parseDsn, parseFields } from './dsn-parser';

const ID = '0b6f2c1e-3f43-4d0a-9a51-1f2b3c4d5e6f';

/** Shaped like an Exchange Online NDR: multipart/report with the original's headers. */
const exchangeNdr = (opts: { dsnEncoding?: 'base64' } = {}) => {
  const deliveryStatus = [
    'Reporting-MTA: dns;BN8PR11MB1234.namprd11.prod.outlook.com',
    'Received-From-MTA: dns;BN8PR11MB1234.namprd11.prod.outlook.com',
    '',
    'Original-Recipient: rfc822;Ravi@Example.com',
    'Final-Recipient: rfc822;ravi@example.com',
    'Action: failed',
    'Status: 5.1.10',
    'Diagnostic-Code: smtp;550 5.1.10 RESOLVER.ADR.RecipientNotFound;',
    ' Recipient not found by SMTP address lookup',
    '',
    'Final-Recipient: rfc822;slow@example.org',
    'Action: delayed',
    'Status: 4.4.7',
    '',
  ].join('\r\n');
  const dsnBody =
    opts.dsnEncoding === 'base64'
      ? Buffer.from(deliveryStatus)
          .toString('base64')
          .replace(/(.{76})/g, '$1\r\n')
      : deliveryStatus;
  return [
    'From: Microsoft Outlook <MicrosoftExchange329e71ec88ae4615bbc36ab6ce41109e@alferix.com>',
    'To: <team@alferix.com>',
    'Subject: Undeliverable: Welcome',
    'Content-Type: multipart/report; report-type=delivery-status;',
    '\tboundary="_000_NDR_BOUNDARY_"',
    'MIME-Version: 1.0',
    '',
    '--_000_NDR_BOUNDARY_',
    'Content-Type: multipart/alternative; boundary="_002_INNER_"',
    '',
    '--_002_INNER_',
    'Content-Type: text/plain; charset="us-ascii"',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    "Your message to ravi@example.com couldn't be delivered.=0D=0A",
    '--_002_INNER_--',
    '',
    '--_000_NDR_BOUNDARY_',
    'Content-Type: message/delivery-status',
    ...(opts.dsnEncoding
      ? [`Content-Transfer-Encoding: ${opts.dsnEncoding}`]
      : []),
    '',
    dsnBody,
    '--_000_NDR_BOUNDARY_',
    'Content-Type: text/rfc822-headers',
    '',
    'From: Team <team@alferix.com>',
    'To: Ravi@Example.com',
    'Subject: Welcome',
    `x-sendora-email-id: ${ID}`,
    'Message-ID: <abc@namprd11.prod.outlook.com>',
    '',
    '--_000_NDR_BOUNDARY_--',
    '',
  ].join('\r\n');
};

describe('parseDsn', () => {
  it('reads every recipient block and our id from the quoted headers', () => {
    expect(parseDsn(exchangeNdr())).toEqual({
      emailId: ID,
      recipients: [
        {
          recipient: 'Ravi@Example.com',
          action: 'failed',
          status: '5.1.10',
          diagnostic:
            '550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup',
        },
        {
          recipient: 'slow@example.org',
          action: 'delayed',
          status: '4.4.7',
          diagnostic: undefined,
        },
      ],
    });
  });

  it('decodes a base64 delivery-status part', () => {
    const out = parseDsn(exchangeNdr({ dsnEncoding: 'base64' }));
    expect(out.recipients.map((r) => r.action)).toEqual(['failed', 'delayed']);
  });

  it('finds the id inside an attached original message (message/rfc822)', () => {
    const mime = [
      'Content-Type: multipart/report; report-type=delivery-status; boundary=B1',
      '',
      '--B1',
      'Content-Type: text/plain',
      '',
      'Delivery failed.',
      '--B1',
      'Content-Type: message/rfc822',
      '',
      'From: team@alferix.com',
      `X-Sendora-Email-Id: ${ID.toUpperCase()}`,
      'Content-Type: text/html',
      '',
      '<p>Hi</p>',
      '--B1--',
    ].join('\n');
    expect(parseDsn(mime)).toEqual({ emailId: ID, recipients: [] });
  });

  it('returns nothing useful for ordinary mail', () => {
    expect(
      parseDsn('From: a@x.com\r\nSubject: Re: hello\r\n\r\nThanks!'),
    ).toEqual({ recipients: [], emailId: undefined });
  });

  it('ignores ids that are not UUIDs', () => {
    expect(
      parseDsn('Content-Type: text/plain\n\nx-sendora-email-id: $ne').emailId,
    ).toBeUndefined();
  });
});

describe('parseFields', () => {
  it('joins folded lines and keeps the first value of a repeated field', () => {
    expect(parseFields('A: one\r\n two\r\nB: x\r\nb: y')).toEqual({
      a: 'one two',
      b: 'x',
    });
  });
});
