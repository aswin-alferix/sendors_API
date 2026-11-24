import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { PasswordHasherService } from './password-hasher.service';
import { TokenCipherService } from './token-cipher.service';

const cipherWithKey = (key = randomBytes(32).toString('base64')) =>
  new TokenCipherService({ get: () => key } as unknown as ConfigService<
    any,
    true
  >);

describe('TokenCipherService', () => {
  it('round-trips plaintext', () => {
    const c = cipherWithKey();
    const enc = c.encrypt('refresh-token-value');
    expect(enc).not.toContain('refresh-token-value');
    expect(c.decrypt(enc)).toBe('refresh-token-value');
  });

  it('uses a fresh IV each time', () => {
    const c = cipherWithKey();
    expect(c.encrypt('x')).not.toBe(c.encrypt('x'));
  });

  it('rejects tampered ciphertext', () => {
    const c = cipherWithKey();
    const parts = c.encrypt('secret').split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => c.decrypt(parts.join('.'))).toThrow();
  });

  it('rejects payloads from a different key', () => {
    expect(() =>
      cipherWithKey().decrypt(cipherWithKey().encrypt('secret')),
    ).toThrow();
  });
});

describe('PasswordHasherService', () => {
  const hasher = new PasswordHasherService();

  it('verifies the right password and rejects the wrong one', async () => {
    const hash = await hasher.hash('correct horse battery');
    expect(hash.startsWith('scrypt$')).toBe(true);
    await expect(hasher.verify('correct horse battery', hash)).resolves.toBe(
      true,
    );
    await expect(hasher.verify('wrong', hash)).resolves.toBe(false);
  });

  it('returns false for malformed hashes', async () => {
    await expect(hasher.verify('x', 'not-a-hash')).resolves.toBe(false);
  });
});
