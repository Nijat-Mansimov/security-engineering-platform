import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Encrypts platform-held secrets at rest (e.g. Forgejo user tokens) with
 * AES-256-GCM. Output format: `v1:<keyId>:<iv>:<tag>:<ciphertext>` (base64url),
 * so keys can be rotated: decrypt accepts any configured key id, encrypt uses
 * the primary key. A KMS-backed implementation can replace the key provider
 * without changing callers (ADR-0012).
 */
export interface SecretCipher {
  encrypt(plaintext: string, associatedData: string): string;
  decrypt(envelope: string, associatedData: string): string;
}

export class SecretDecryptionError extends Error {
  constructor() {
    super('Secret could not be decrypted');
    this.name = 'SecretDecryptionError';
  }
}

const VERSION = 'v1';

export class AesGcmSecretCipher implements SecretCipher {
  private readonly keys: Map<string, Buffer>;

  /**
   * @param primaryKeyId key id used for new encryptions
   * @param keys map of key id -> 32-byte key
   */
  constructor(
    private readonly primaryKeyId: string,
    keys: Record<string, Buffer>,
  ) {
    this.keys = new Map(Object.entries(keys));
    for (const [id, key] of this.keys) {
      if (!/^[a-z0-9-]{1,32}$/.test(id)) throw new Error('invalid key id');
      if (key.length !== 32) throw new Error(`key ${id} must be 32 bytes`);
    }
    if (!this.keys.has(primaryKeyId)) throw new Error('primary key missing');
  }

  /** Builds a cipher from a 64-char hex key (single-key configuration). */
  static fromHexKey(hexKey: string, keyId = 'k1'): AesGcmSecretCipher {
    if (!/^[0-9a-f]{64}$/i.test(hexKey))
      throw new Error('encryption key must be 64 hex characters');
    return new AesGcmSecretCipher(keyId, { [keyId]: Buffer.from(hexKey, 'hex') });
  }

  encrypt(plaintext: string, associatedData: string): string {
    const key = this.keys.get(this.primaryKeyId)!;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(associatedData, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, this.primaryKeyId, iv, tag, ciphertext]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join(':');
  }

  decrypt(envelope: string, associatedData: string): string {
    const parts = envelope.split(':');
    if (parts.length !== 5 || parts[0] !== VERSION) throw new SecretDecryptionError();
    const [, keyId, ivB64, tagB64, ctB64] = parts as [string, string, string, string, string];
    const key = this.keys.get(keyId);
    if (!key) throw new SecretDecryptionError();
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
      decipher.setAAD(Buffer.from(associatedData, 'utf8'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(ctB64, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new SecretDecryptionError();
    }
  }
}

// ---------------------------------------------------------------------------
// Opaque bearer tokens (e.g. git access tokens): shown once, stored as SHA-256.
// ---------------------------------------------------------------------------

export interface GeneratedToken {
  /** Full token, returned to the user exactly once. */
  token: string;
  /** SHA-256 hex digest stored in the database. */
  hash: string;
  /** Non-secret prefix for display/identification (e.g. `sep_git_AbC1`). */
  displayPrefix: string;
}

/** 256 bits of entropy; the prefix makes leaked tokens detectable by secret scanners. */
export function generateToken(prefix: string): GeneratedToken {
  if (!/^[a-z]+_[a-z]+_$/.test(prefix)) throw new Error('token prefix must look like "sep_git_"');
  const token = `${prefix}${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashToken(token), displayPrefix: token.slice(0, prefix.length + 4) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function constantTimeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function hmacSha256Hex(secret: string, payload: Buffer | string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

/** Verifies a hex HMAC-SHA256 signature (webhooks) in constant time. */
export function verifyHmacSha256Hex(
  secret: string,
  payload: Buffer | string,
  signature: string,
): boolean {
  if (!/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = Buffer.from(hmacSha256Hex(secret, payload), 'hex');
  return timingSafeEqual(expected, Buffer.from(signature.toLowerCase(), 'hex'));
}

/** Derives a purpose-bound secret, e.g. a per-tenant webhook secret. */
export function deriveSecret(masterSecret: string, purpose: string): string {
  return hmacSha256Hex(masterSecret, `sep:derive:${purpose}`);
}

export * from './envelope';
export * from './signatures';
export * from './kms';
