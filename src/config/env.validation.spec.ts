import { randomBytes } from 'node:crypto';
import { validateEnv } from './env.validation';

const valid = {
  MONGODB_URI: 'mongodb://localhost:27017/sendora',
  JWT_ACCESS_SECRET: 'x'.repeat(40),
  TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
};

describe('validateEnv', () => {
  it('applies defaults', () => {
    const env = validateEnv(valid);
    expect(env.PORT).toBe(8000);
    expect(env.MS_TENANT_ID).toBe('common');
  });

  it('coerces numeric strings', () => {
    expect(validateEnv({ ...valid, PORT: '9000' }).PORT).toBe(9000);
  });

  it('fails on a missing database URI', () => {
    const { MONGODB_URI: _omit, ...rest } = valid;
    expect(() => validateEnv(rest)).toThrow(
      /Invalid environment configuration/,
    );
  });

  it('fails on a short JWT secret', () => {
    expect(() => validateEnv({ ...valid, JWT_ACCESS_SECRET: 'short' })).toThrow(
      /at least 32/,
    );
  });

  it('fails on a wrong-length encryption key', () => {
    expect(() =>
      validateEnv({
        ...valid,
        TOKEN_ENCRYPTION_KEY: randomBytes(16).toString('base64'),
      }),
    ).toThrow(/32 bytes/);
  });
});
