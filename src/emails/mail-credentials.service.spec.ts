import { MailCredentialsService } from './mail-credentials.service';

const query = (value: unknown) => {
  const q = {
    lean: () => q,
    select: () => q,
    exec: () => Promise.resolve(value),
  };
  return q;
};

const TOKEN = 'A'.repeat(32);

describe('MailCredentialsService', () => {
  const cipher = {
    encrypt: jest.fn((s: string) => `enc(${s})`),
    decrypt: jest.fn((s: string) => {
      if (!s.startsWith('enc(')) throw new Error('bad');
      return s.slice(4, -1);
    }),
  };
  let webhooks: {
    enabled: boolean;
    register: jest.Mock;
    unregister: jest.Mock;
  };
  let model: Record<string, jest.Mock>;
  let service: MailCredentialsService;

  beforeEach(() => {
    jest.clearAllMocks();
    model = {
      findOne: jest.fn(() => query(null)),
      updateOne: jest.fn(() => query({})),
    };
    webhooks = {
      enabled: true,
      register: jest.fn(),
      unregister: jest.fn(),
    };
    service = new MailCredentialsService(
      model as any,
      cipher as any,
      webhooks as any,
    );
  });

  it('saves keys encrypted and only reports the last 4 characters', async () => {
    webhooks.register.mockResolvedValue({ ok: true, id: 'wh1', secret: 's' });
    model.findOne
      .mockReturnValueOnce(query(null)) // before
      .mockReturnValueOnce(
        query({
          resendApiKeyEnc: 'enc(x)',
          resendApiKeyHint: 'cdef',
          resendWebhookId: 'wh1',
          resendWebhookSecretEnc: 'enc(s)',
        }),
      );
    const out = await service.save('u1', 'resend', ' re_abcdef ');
    expect(model.updateOne).toHaveBeenNthCalledWith(
      1,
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
      resend: { saved: true, hint: 'cdef', tracking: true },
      sendgrid: { saved: false },
    });
    expect(JSON.stringify(out)).not.toContain('re_abcdef');
  });

  it('registers a Resend webhook and stores its secret encrypted', async () => {
    webhooks.register.mockResolvedValue({
      ok: true,
      id: 'wh1',
      secret: 'whsec_abc',
    });
    await service.save('u1', 'resend', 're_newkey123');

    const [provider, key, token] = webhooks.register.mock.calls[0];
    expect(provider).toBe('resend');
    expect(key).toBe('re_newkey123');
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(model.updateOne).toHaveBeenLastCalledWith(
      { userId: 'u1' },
      {
        $set: {
          resendWebhookToken: token,
          resendWebhookId: 'wh1',
          resendWebhookSecretEnc: 'enc(whsec_abc)',
        },
        $unset: { resendTrackingError: '' },
      },
    );
  });

  it('stores the SendGrid public key as is', async () => {
    webhooks.register.mockResolvedValue({ ok: true, id: 'sg1', secret: 'PUB' });
    await service.save('u1', 'sendgrid', 'SG.newkey');
    expect(model.updateOne.mock.calls.at(-1)[1].$set).toMatchObject({
      sendgridWebhookId: 'sg1',
      sendgridWebhookPublicKey: 'PUB',
    });
  });

  it('replacing a key deletes the old webhook with the old key and keeps the token', async () => {
    model.findOne.mockReturnValueOnce(
      query({
        resendApiKeyEnc: 'enc(re_old)',
        resendWebhookId: 'wh-old',
        resendWebhookToken: TOKEN,
      }),
    );
    webhooks.register.mockResolvedValue({
      ok: true,
      id: 'wh-new',
      secret: 's',
    });
    await service.save('u1', 'resend', 're_newkey123');
    expect(webhooks.unregister).toHaveBeenCalledWith(
      'resend',
      're_old',
      'wh-old',
    );
    expect(webhooks.register).toHaveBeenCalledWith(
      'resend',
      're_newkey123',
      TOKEN,
    );
  });

  it('keeps the key and records why tracking could not be turned on', async () => {
    webhooks.register.mockResolvedValue({
      ok: false,
      error: 'Delivery tracking needs a Resend API key with Full access.',
    });
    model.findOne.mockReturnValueOnce(query(null)).mockReturnValueOnce(
      query({
        resendApiKeyEnc: 'enc(x)',
        resendApiKeyHint: 'abcd',
        resendTrackingError:
          'Delivery tracking needs a Resend API key with Full access.',
      }),
    );
    const out = await service.save('u1', 'resend', 're_sendonly1');
    expect(model.updateOne.mock.calls.at(-1)[1]).toMatchObject({
      $set: {
        resendTrackingError:
          'Delivery tracking needs a Resend API key with Full access.',
      },
      $unset: { resendWebhookId: '', resendWebhookSecretEnc: '' },
    });
    expect(out.resend).toEqual({
      saved: true,
      hint: 'abcd',
      tracking: false,
      trackingError:
        'Delivery tracking needs a Resend API key with Full access.',
    });
  });

  it('skips registration when WEBHOOK_BASE_URL is not set', async () => {
    webhooks.enabled = false;
    model.findOne
      .mockReturnValueOnce(query(null))
      .mockReturnValueOnce(query({ sendgridApiKeyEnc: 'enc(x)' }));
    const out = await service.save('u1', 'sendgrid', 'SG.key1234');
    expect(webhooks.register).not.toHaveBeenCalled();
    expect(out.sendgrid).toMatchObject({ saved: true, tracking: false });
    expect(out.sendgrid).toHaveProperty('trackingError');
  });

  it('removing a key deletes its webhook', async () => {
    model.findOne.mockReturnValueOnce(
      query({ sendgridApiKeyEnc: 'enc(SG.old)', sendgridWebhookId: 'sg1' }),
    );
    await service.remove('u1', 'sendgrid');
    expect(webhooks.unregister).toHaveBeenCalledWith(
      'sendgrid',
      'SG.old',
      'sg1',
    );
    expect(model.updateOne.mock.calls[0][1].$unset).toMatchObject({
      sendgridApiKeyEnc: '',
      sendgridWebhookId: '',
      sendgridWebhookPublicKey: '',
    });
  });

  it('decrypts the saved key for sending', async () => {
    model.findOne.mockReturnValue(query({ sendgridApiKeyEnc: 'enc(SG.key)' }));
    await expect(service.apiKey('u1', 'sendgrid')).resolves.toBe('SG.key');
  });

  it('returns nothing when the saved key cannot be decrypted', async () => {
    model.findOne.mockReturnValue(query({ resendApiKeyEnc: 'garbage' }));
    await expect(service.apiKey('u1', 'resend')).resolves.toBeUndefined();
  });

  describe('webhookTarget', () => {
    it('resolves a token to its owner and decrypted secret', async () => {
      model.findOne.mockReturnValue(
        query({ userId: 'u1', resendWebhookSecretEnc: 'enc(whsec_x)' }),
      );
      await expect(service.webhookTarget('resend', TOKEN)).resolves.toEqual({
        userId: 'u1',
        verifier: 'whsec_x',
      });
      expect(model.findOne).toHaveBeenCalledWith({ resendWebhookToken: TOKEN });
    });

    it('rejects malformed tokens without a lookup', async () => {
      await expect(
        service.webhookTarget('resend', 'short'),
      ).resolves.toBeUndefined();
      expect(model.findOne).not.toHaveBeenCalled();
    });

    it('is undefined when tracking is not set up for that token', async () => {
      model.findOne.mockReturnValue(query({ userId: 'u1' }));
      await expect(
        service.webhookTarget('sendgrid', TOKEN),
      ).resolves.toBeUndefined();
    });
  });
});
