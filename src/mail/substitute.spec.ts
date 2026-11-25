import {
  AUTO_PLACEHOLDER_KEYS,
  appendSignatureIfMissing,
  buildPersonalizationContext,
  extractPlaceholders,
  substitute,
} from './substitute';

describe('substitute', () => {
  const contacts = new Map([
    [
      'jane@acme.com',
      {
        name: 'Jane Doe',
        role: 'CTO',
        company: 'Acme',
        email: 'jane@acme.com',
      },
    ],
  ]);
  const ctx = (emails: string[]) =>
    buildPersonalizationContext({
      recipientEmails: emails,
      contactsByEmail: contacts,
      senderName: 'Aswin',
      signatureHtml: '<p>Sig</p>',
      customVariables: { 'Start Date': 'Dec 1', Name: 'should not win' },
    });

  it('fills bracket and mustache forms, including company aliases', () => {
    const out = substitute(
      'Hi [name] ({{job_title}}) at [Company]/{{organisation}} from [Your Name] on [Start Date]',
      ctx(['jane@acme.com']),
    );
    expect(out).toBe('Hi Jane Doe (CTO) at Acme/Acme from Aswin on Dec 1');
  });

  it('derives a name for unknown recipients and uses "team" for several', () => {
    expect(substitute('[Name]', ctx(['john.smith@x.io']))).toBe('John Smith');
    expect(substitute('[Name]', ctx(['a@x.io', 'b@x.io']))).toBe('team');
  });

  it('lists only custom placeholders as needing input', () => {
    const keys = extractPlaceholders('[Name] [Company] [Start Date]').filter(
      (k) => !AUTO_PLACEHOLDER_KEYS.has(k),
    );
    expect(keys).toEqual(['Start Date']);
  });

  it('appends the signature unless the template places it', () => {
    expect(
      appendSignatureIfMissing('<p>x</p>', '<p>x</p>', '<p>Sig</p>'),
    ).toContain('Sig');
    expect(
      appendSignatureIfMissing('<p>x</p>', '[Signature]', '<p>Sig</p>'),
    ).toBe('<p>x</p>');
  });
});
