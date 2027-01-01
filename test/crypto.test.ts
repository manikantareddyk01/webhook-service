import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, generateApiKey, generateSigningSecret, hashApiKey } from '../src/lib/crypto.js';

describe('crypto helpers', () => {
  it('round-trips a signing secret through AES-256-GCM', () => {
    const key = randomBytes(32);
    const secret = generateSigningSecret();
    const stored = encryptSecret(secret, key);
    expect(stored).not.toContain(secret);
    expect(decryptSecret(stored, key)).toBe(secret);
  });

  it('fails to decrypt with the wrong key or tampered ciphertext', () => {
    const stored = encryptSecret('whsec_abc', randomBytes(32));
    expect(() => decryptSecret(stored, randomBytes(32))).toThrow();
    const key = randomBytes(32);
    const parts = encryptSecret('whsec_abc', key).split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
  });

  it('makes secrets and keys in the expected formats', () => {
    const secret = generateSigningSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{32}$/);
    expect(Buffer.from(secret.slice('whsec_'.length), 'base64')).toHaveLength(24);
    expect(generateApiKey()).toMatch(/^whk_[A-Za-z0-9_-]{43}$/);
    expect(hashApiKey('x')).toHaveLength(32);
  });
});
