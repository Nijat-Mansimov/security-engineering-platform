import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { SecretDecryptionError } from './index';

/**
 * Envelope encryption for credentials held by the platform (ADR-0015).
 *
 * Every secret gets its own random 256-bit data key (DEK). The secret is
 * encrypted with the DEK (AES-256-GCM, associated data binds it to its row),
 * and the DEK is wrapped by a key-encryption key (KEK) from a
 * KeyEncryptionKeyProvider. Only the provider sees KEK material, so a KMS/HSM
 * provider can replace the local one without changing stored data or callers.
 *
 * Envelope: `v1e:<kekId>:<wrappedDek>:<iv>:<tag>:<ciphertext>` (base64url parts).
 */
export interface KeyEncryptionKeyProvider {
  readonly primaryKeyId: string;
  wrap(dataKey: Buffer, associatedData: string): Promise<{ keyId: string; wrapped: Buffer }>;
  unwrap(keyId: string, wrapped: Buffer, associatedData: string): Promise<Buffer>;
}

const KEY_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

/** KEKs from configuration (`id:hex64[,id:hex64…]`, first entry is primary). */
export class LocalKeyEncryptionKeyProvider implements KeyEncryptionKeyProvider {
  private readonly keys = new Map<string, Buffer>();
  readonly primaryKeyId: string;

  constructor(primaryKeyId: string, keys: Record<string, Buffer>) {
    for (const [id, key] of Object.entries(keys)) {
      if (!KEY_ID_RE.test(id)) throw new Error('invalid key-encryption key id');
      if (key.length !== 32) throw new Error(`key-encryption key ${id} must be 32 bytes`);
      this.keys.set(id, key);
    }
    if (!this.keys.has(primaryKeyId)) throw new Error('primary key-encryption key missing');
    this.primaryKeyId = primaryKeyId;
  }

  static fromKeyring(keyring: string): LocalKeyEncryptionKeyProvider {
    const entries = keyring
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (entries.length === 0) throw new Error('key-encryption keyring is empty');
    const keys: Record<string, Buffer> = {};
    let primary: string | undefined;
    for (const entry of entries) {
      const match = /^([A-Za-z0-9_-]{1,32}):([0-9a-fA-F]{64})$/.exec(entry);
      if (!match) throw new Error('key-encryption keyring entries must look like "<id>:<64 hex>"');
      const [, id, hex] = match as unknown as [string, string, string];
      if (keys[id]) throw new Error(`duplicate key-encryption key id ${id}`);
      keys[id] = Buffer.from(hex, 'hex');
      primary ??= id;
    }
    return new LocalKeyEncryptionKeyProvider(primary!, keys);
  }

  has(keyId: string): boolean {
    return this.keys.has(keyId);
  }

  async wrap(dataKey: Buffer, associatedData: string) {
    const kek = this.keys.get(this.primaryKeyId)!;
    return { keyId: this.primaryKeyId, wrapped: seal(kek, dataKey, `kek:${associatedData}`) };
  }

  async unwrap(keyId: string, wrapped: Buffer, associatedData: string) {
    const kek = this.keys.get(keyId);
    if (!kek) throw new SecretDecryptionError();
    return open(kek, wrapped, `kek:${associatedData}`);
  }
}

function seal(key: Buffer, plaintext: Buffer, associatedData: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(associatedData, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

function open(key: Buffer, sealed: Buffer, associatedData: string): Buffer {
  if (sealed.length < 12 + 16 + 1) throw new SecretDecryptionError();
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
    decipher.setAAD(Buffer.from(associatedData, 'utf8'));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
  } catch {
    throw new SecretDecryptionError();
  }
}

const ENVELOPE_VERSION = 'v1e';
const MAX_PLAINTEXT_BYTES = 8 * 1024;

export class EnvelopeCipher {
  constructor(private readonly kek: KeyEncryptionKeyProvider) {}

  get primaryKeyId(): string {
    return this.kek.primaryKeyId;
  }

  async encrypt(
    plaintext: string,
    associatedData: string,
  ): Promise<{ envelope: string; kekId: string }> {
    const data = Buffer.from(plaintext, 'utf8');
    if (data.length === 0 || data.length > MAX_PLAINTEXT_BYTES) {
      throw new Error('secret must be between 1 byte and 8 KiB');
    }
    const dataKey = randomBytes(32);
    try {
      const { keyId, wrapped } = await this.kek.wrap(dataKey, associatedData);
      const sealed = seal(dataKey, data, associatedData);
      const envelope = [
        ENVELOPE_VERSION,
        keyId,
        wrapped.toString('base64url'),
        sealed.subarray(0, 12).toString('base64url'),
        sealed.subarray(12, 28).toString('base64url'),
        sealed.subarray(28).toString('base64url'),
      ].join(':');
      return { envelope, kekId: keyId };
    } finally {
      dataKey.fill(0);
    }
  }

  async decrypt(envelope: string, associatedData: string): Promise<string> {
    const parts = envelope.split(':');
    if (parts.length !== 6 || parts[0] !== ENVELOPE_VERSION) throw new SecretDecryptionError();
    const [, keyId, wrapped, iv, tag, ciphertext] = parts as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    if (!KEY_ID_RE.test(keyId)) throw new SecretDecryptionError();
    const dataKey = await this.kek.unwrap(keyId, Buffer.from(wrapped, 'base64url'), associatedData);
    try {
      const sealed = Buffer.concat([
        Buffer.from(iv, 'base64url'),
        Buffer.from(tag, 'base64url'),
        Buffer.from(ciphertext, 'base64url'),
      ]);
      return open(dataKey, sealed, associatedData).toString('utf8');
    } finally {
      dataKey.fill(0);
    }
  }

  /** Key id an envelope was wrapped with (for re-wrapping after KEK rotation). */
  static keyIdOf(envelope: string): string | null {
    const parts = envelope.split(':');
    return parts.length === 6 && parts[0] === ENVELOPE_VERSION ? (parts[1] ?? null) : null;
  }
}
