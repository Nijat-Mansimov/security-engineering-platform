import { randomBytes } from 'node:crypto';
import {
  AesGcmSecretCipher,
  SecretDecryptionError,
  constantTimeEqual,
  deriveSecret,
  hmacSha256Hex,
  verifyHmacSha256Hex,
  generateToken,
  hashToken,
} from './index';

const hex = () => randomBytes(32).toString('hex');

describe('AesGcmSecretCipher', () => {
  it('round-trips with associated data', () => {
    const cipher = AesGcmSecretCipher.fromHexKey(hex());
    const envelope = cipher.encrypt('forgejo-token-123', 'git_user_accounts:u1');
    expect(envelope.startsWith('v1:k1:')).toBe(true);
    expect(envelope).not.toContain('forgejo-token-123');
    expect(cipher.decrypt(envelope, 'git_user_accounts:u1')).toBe('forgejo-token-123');
  });

  it('uses a fresh IV per encryption', () => {
    const cipher = AesGcmSecretCipher.fromHexKey(hex());
    expect(cipher.encrypt('x', 'a')).not.toBe(cipher.encrypt('x', 'a'));
  });

  it('rejects a different associated data (ciphertext swapping between rows)', () => {
    const cipher = AesGcmSecretCipher.fromHexKey(hex());
    const envelope = cipher.encrypt('secret', 'row:1');
    expect(() => cipher.decrypt(envelope, 'row:2')).toThrow(SecretDecryptionError);
  });

  it('rejects tampered ciphertext, wrong keys and malformed envelopes', () => {
    const cipher = AesGcmSecretCipher.fromHexKey(hex());
    const envelope = cipher.encrypt('secret', 'a');
    const parts = envelope.split(':');
    parts[4] = Buffer.from('tampered').toString('base64url');
    expect(() => cipher.decrypt(parts.join(':'), 'a')).toThrow(SecretDecryptionError);
    expect(() => AesGcmSecretCipher.fromHexKey(hex()).decrypt(envelope, 'a')).toThrow(
      SecretDecryptionError,
    );
    expect(() => cipher.decrypt('garbage', 'a')).toThrow(SecretDecryptionError);
  });

  it('supports key rotation (old key decrypts, primary encrypts)', () => {
    const k1 = randomBytes(32);
    const k2 = randomBytes(32);
    const old = new AesGcmSecretCipher('k1', { k1 });
    const rotated = new AesGcmSecretCipher('k2', { k1, k2 });
    const legacy = old.encrypt('s', 'a');
    expect(rotated.decrypt(legacy, 'a')).toBe('s');
    expect(rotated.encrypt('s', 'a').startsWith('v1:k2:')).toBe(true);
  });

  it('validates key material', () => {
    expect(() => AesGcmSecretCipher.fromHexKey('short')).toThrow();
    expect(() => new AesGcmSecretCipher('k1', { k1: randomBytes(16) })).toThrow();
  });
});

describe('tokens', () => {
  it('generates prefixed high-entropy tokens and stores only the hash', () => {
    const a = generateToken('sep_git_');
    const b = generateToken('sep_git_');
    expect(a.token).toMatch(/^sep_git_[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.displayPrefix).toBe(a.token.slice(0, 12));
  });

  it('compares in constant time', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('HMAC', () => {
  it('verifies signatures and rejects tampering', () => {
    const body = Buffer.from('{"ref":"refs/heads/main"}');
    const sig = hmacSha256Hex('secret', body);
    expect(verifyHmacSha256Hex('secret', body, sig)).toBe(true);
    expect(verifyHmacSha256Hex('secret', body, sig.toUpperCase())).toBe(true);
    expect(verifyHmacSha256Hex('other', body, sig)).toBe(false);
    expect(verifyHmacSha256Hex('secret', Buffer.from('{}'), sig)).toBe(false);
    expect(verifyHmacSha256Hex('secret', body, 'not-hex')).toBe(false);
  });

  it('derives distinct purpose-bound secrets', () => {
    expect(deriveSecret('m', 'tenant:a')).not.toBe(deriveSecret('m', 'tenant:b'));
    expect(deriveSecret('m', 'tenant:a')).toBe(deriveSecret('m', 'tenant:a'));
  });
});
