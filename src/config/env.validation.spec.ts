import { randomBytes } from 'node:crypto';
import { frontendOrigins, validateEnv } from './env.validation';

const valid = {
  MONGODB_URI: 'mongodb://localhost:27017/sendora',
  JWT_ACCESS_SECRET: 'x'.repeat(40),
  TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
};

describe('validateEnv', () => {
  it('applies defaults', () => {
    const env = validateEnv(valid);
    expect(env.PORT).toBe(8000);
    // Unset: the Microsoft service falls back to AZURE_AD_TENANT_ID, then "common".
    expect(env.MS_TENANT_ID).toBeUndefined();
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

  it('accepts several comma-separated frontend origins', () => {
    const env = validateEnv({
      ...valid,
      FRONTEND_URL: 'http://localhost:3000, http://localhost:3001/',
    });
    expect(frontendOrigins(env.FRONTEND_URL)).toEqual([
      'http://localhost:3000',
      'http://localhost:3001',
    ]);
  });

  it('fails on an invalid frontend origin', () => {
    expect(() =>
      validateEnv({ ...valid, FRONTEND_URL: 'http://localhost:3000, nope' }),
    ).toThrow(/FRONTEND_URL/);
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
