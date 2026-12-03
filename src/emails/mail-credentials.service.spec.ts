import { MailCredentialsService } from './mail-credentials.service';

const query = (value: unknown) => {
  const q = {
    lean: () => q,
    select: () => q,
    exec: () => Promise.resolve(value),
  };
  return q;
};

describe('MailCredentialsService', () => {
  const cipher = {
    encrypt: jest.fn((s: string) => `enc(${s})`),
    decrypt: jest.fn((s: string) => s.slice(4, -1)),
  };
  let model: Record<string, jest.Mock>;
  let service: MailCredentialsService;

  beforeEach(() => {
    model = {
      findOne: jest.fn(() => query(null)),
      updateOne: jest.fn(() => query({})),
    };
    service = new MailCredentialsService(model as any, cipher as any);
  });

  it('saves keys encrypted and only reports the last 4 characters', async () => {
    model.findOne.mockReturnValue(
      query({ resendApiKeyEnc: 'enc(x)', resendApiKeyHint: 'cdef' }),
    );
    const out = await service.save('u1', 'resend', ' re_abcdef ');
    expect(model.updateOne).toHaveBeenCalledWith(
      { userId: 'u1' },
      {
        $set: {
          resendApiKeyEnc: 'enc(re_abcdef)',
          resendApiKeyHint: 'cdef',
        },
      },
      { upsert: true },
    );
    expect(out).toEqual({
      resend: { saved: true, hint: 'cdef' },
      sendgrid: { saved: false },
    });
    expect(JSON.stringify(out)).not.toContain('re_abcdef');
  });

  it('decrypts the saved key for sending', async () => {
    model.findOne.mockReturnValue(query({ sendgridApiKeyEnc: 'enc(SG.key)' }));
    await expect(service.apiKey('u1', 'sendgrid')).resolves.toBe('SG.key');
  });

  it('returns nothing when the saved key cannot be decrypted', async () => {
    model.findOne.mockReturnValue(query({ resendApiKeyEnc: 'garbage' }));
    cipher.decrypt.mockImplementationOnce(() => {
      throw new Error('bad');
    });
    await expect(service.apiKey('u1', 'resend')).resolves.toBeUndefined();
  });
});
