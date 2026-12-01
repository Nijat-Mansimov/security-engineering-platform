import { randomBytes } from 'node:crypto';
import {
  EnvelopeCipher,
  LocalKeyEncryptionKeyProvider,
  SecretDecryptionError,
  signWebhookPayload,
  verifyWebhookSignature,
} from './index';

const hex = () => randomBytes(32).toString('hex');

describe('EnvelopeCipher', () => {
  it('round-trips and never contains the plaintext', async () => {
    const cipher = new EnvelopeCipher(LocalKeyEncryptionKeyProvider.fromKeyring(`k1:${hex()}`));
    const { envelope, kekId } = await cipher.encrypt('splunk-token-value', 'cred:t1:i1');
    expect(kekId).toBe('k1');
    expect(envelope.startsWith('v1e:k1:')).toBe(true);
    expect(envelope).not.toContain('splunk-token-value');
    await expect(cipher.decrypt(envelope, 'cred:t1:i1')).resolves.toBe('splunk-token-value');
  });

  it('uses a fresh data key per secret', async () => {
    const cipher = new EnvelopeCipher(LocalKeyEncryptionKeyProvider.fromKeyring(`k1:${hex()}`));
    const a = (await cipher.encrypt('x', 'a')).envelope.split(':');
    const b = (await cipher.encrypt('x', 'a')).envelope.split(':');
    expect(a[2]).not.toBe(b[2]);
    expect(a[5]).not.toBe(b[5]);
  });

  it('binds the secret and the wrapped key to the associated data', async () => {
    const cipher = new EnvelopeCipher(LocalKeyEncryptionKeyProvider.fromKeyring(`k1:${hex()}`));
    const { envelope } = await cipher.encrypt('s', 'row:1');
    await expect(cipher.decrypt(envelope, 'row:2')).rejects.toBeInstanceOf(SecretDecryptionError);
  });

  it('rejects tampering, unknown keys and malformed envelopes', async () => {
    const cipher = new EnvelopeCipher(LocalKeyEncryptionKeyProvider.fromKeyring(`k1:${hex()}`));
    const { envelope } = await cipher.encrypt('s', 'a');
    const parts = envelope.split(':');
    parts[5] = Buffer.from('tampered').toString('base64url');
    await expect(cipher.decrypt(parts.join(':'), 'a')).rejects.toBeInstanceOf(
      SecretDecryptionError,
    );
    const other = new EnvelopeCipher(LocalKeyEncryptionKeyProvider.fromKeyring(`k1:${hex()}`));
    await expect(other.decrypt(envelope, 'a')).rejects.toBeInstanceOf(SecretDecryptionError);
    await expect(cipher.decrypt('v1:k1:a:b:c', 'a')).rejects.toBeInstanceOf(SecretDecryptionError);
    await expect(
      cipher.decrypt(envelope.replace('v1e:k1:', 'v1e:k9:'), 'a'),
    ).rejects.toBeInstanceOf(SecretDecryptionError);
  });

  it('supports KEK rotation (old KEK still unwraps, new KEK wraps)', async () => {
    const k1 = hex();
    const old = new EnvelopeCipher(LocalKeyEncryptionKeyProvider.fromKeyring(`k1:${k1}`));
    const rotated = new EnvelopeCipher(
      LocalKeyEncryptionKeyProvider.fromKeyring(`k2:${hex()},k1:${k1}`),
    );
    const { envelope } = await old.encrypt('s', 'a');
    await expect(rotated.decrypt(envelope, 'a')).resolves.toBe('s');
    const fresh = await rotated.encrypt('s', 'a');
    expect(fresh.kekId).toBe('k2');
    expect(EnvelopeCipher.keyIdOf(fresh.envelope)).toBe('k2');
  });

  it('validates keyrings and secret sizes', async () => {
    expect(() => LocalKeyEncryptionKeyProvider.fromKeyring('')).toThrow();
    expect(() => LocalKeyEncryptionKeyProvider.fromKeyring('k1:abcd')).toThrow();
    expect(() => LocalKeyEncryptionKeyProvider.fromKeyring(`k1:${hex()},k1:${hex()}`)).toThrow();
    const cipher = new EnvelopeCipher(LocalKeyEncryptionKeyProvider.fromKeyring(`k1:${hex()}`));
    await expect(cipher.encrypt('', 'a')).rejects.toThrow();
    await expect(cipher.encrypt('x'.repeat(9000), 'a')).rejects.toThrow();
  });
});

describe('webhook signatures', () => {
  const secret = 'whsec-' + 'y'.repeat(40);
  it('signs timestamp and body; verifies within tolerance only', () => {
    const sig = signWebhookPayload(secret, 1_700_000_000, '{"a":1}');
    expect(sig).toMatch(/^v1=[0-9a-f]{64}$/);
    expect(
      verifyWebhookSignature(secret, 1_700_000_000, '{"a":1}', sig, { now: 1_700_000_100 }),
    ).toBe(true);
    expect(
      verifyWebhookSignature(secret, 1_700_000_000, '{"a":1}', sig, { now: 1_700_001_000 }),
    ).toBe(false);
    expect(
      verifyWebhookSignature(secret, 1_700_000_000, '{"a":2}', sig, { now: 1_700_000_000 }),
    ).toBe(false);
    expect(
      verifyWebhookSignature('other', 1_700_000_000, '{"a":1}', sig, { now: 1_700_000_000 }),
    ).toBe(false);
    expect(
      verifyWebhookSignature(secret, 1_700_000_000, '{"a":1}', 'v1=zz', { now: 1_700_000_000 }),
    ).toBe(false);
  });
});
