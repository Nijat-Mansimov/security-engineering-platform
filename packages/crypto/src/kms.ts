import { createHash } from 'node:crypto';
import { SecretDecryptionError } from './index';
import { type KeyEncryptionKeyProvider, LocalKeyEncryptionKeyProvider } from './envelope';

/**
 * KMS-backed key-encryption keys (ADR-0021). The KEK never leaves the KMS: the
 * platform sends the 32-byte data key to KMS Encrypt/Decrypt. The encryption
 * context binds every wrapped key to its row (hash of the associated data), so
 * a wrapped key copied to another row does not decrypt — and every unwrap is
 * visible in the KMS audit log (CloudTrail).
 *
 * The KMS client is injected (a structural subset of the AWS SDK v3 client),
 * so tests run without AWS and other KMS implementations can be adapted.
 */
export interface KmsClientLike {
  encrypt(input: {
    KeyId: string;
    Plaintext: Uint8Array;
    EncryptionContext: Record<string, string>;
  }): Promise<{ CiphertextBlob?: Uint8Array | undefined }>;
  decrypt(input: {
    KeyId: string;
    CiphertextBlob: Uint8Array;
    EncryptionContext: Record<string, string>;
  }): Promise<{ Plaintext?: Uint8Array | undefined }>;
}

const KEY_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const KMS_KEY_RE =
  /^(arn:aws[a-z-]*:kms:[a-z0-9-]+:\d{12}:(key|alias)\/[A-Za-z0-9/_-]+|alias\/[A-Za-z0-9/_-]+)$/;

/** Parses `"<id>=<key ARN or alias>[,…]"` (first entry is primary). */
export function parseKmsKeyMap(value: string): { primary: string; keys: Record<string, string> } {
  const keys: Record<string, string> = {};
  let primary: string | undefined;
  for (const entry of value
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean)) {
    const index = entry.indexOf('=');
    const id = entry.slice(0, index);
    const keyRef = entry.slice(index + 1);
    if (index < 1 || !KEY_ID_RE.test(id) || !KMS_KEY_RE.test(keyRef)) {
      throw new Error(
        'KMS key entries must look like "<id>=arn:aws:kms:<region>:<account>:key/<id>"',
      );
    }
    if (keys[id]) throw new Error(`duplicate KMS key id ${id}`);
    keys[id] = keyRef;
    primary ??= id;
  }
  if (!primary) throw new Error('KMS key map is empty');
  return { primary, keys };
}

export class KmsKeyEncryptionKeyProvider implements KeyEncryptionKeyProvider {
  readonly primaryKeyId: string;

  constructor(
    private readonly client: KmsClientLike,
    private readonly keys: Record<string, string>,
    primaryKeyId: string,
  ) {
    if (!keys[primaryKeyId]) throw new Error('primary KMS key missing');
    this.primaryKeyId = primaryKeyId;
  }

  has(keyId: string): boolean {
    return keyId in this.keys;
  }

  private static context(associatedData: string): Record<string, string> {
    return {
      purpose: 'sep-credential-dek',
      binding: createHash('sha256').update(associatedData, 'utf8').digest('base64url'),
    };
  }

  async wrap(dataKey: Buffer, associatedData: string) {
    const result = await this.client.encrypt({
      KeyId: this.keys[this.primaryKeyId]!,
      Plaintext: dataKey,
      EncryptionContext: KmsKeyEncryptionKeyProvider.context(associatedData),
    });
    if (!result.CiphertextBlob?.length) throw new Error('KMS returned no ciphertext');
    return { keyId: this.primaryKeyId, wrapped: Buffer.from(result.CiphertextBlob) };
  }

  async unwrap(keyId: string, wrapped: Buffer, associatedData: string) {
    const keyRef = this.keys[keyId];
    if (!keyRef) throw new SecretDecryptionError();
    try {
      const result = await this.client.decrypt({
        KeyId: keyRef,
        CiphertextBlob: wrapped,
        EncryptionContext: KmsKeyEncryptionKeyProvider.context(associatedData),
      });
      if (result.Plaintext?.length !== 32) throw new SecretDecryptionError();
      return Buffer.from(result.Plaintext);
    } catch (error) {
      if (error instanceof SecretDecryptionError) throw error;
      // InvalidCiphertextException (wrong row/context) or an unusable key.
      const name = (error as { name?: string }).name;
      if (name === 'InvalidCiphertextException' || name === 'IncorrectKeyException') {
        throw new SecretDecryptionError();
      }
      throw error; // throttling/network: retryable, not a decryption failure
    }
  }
}

/**
 * Wraps with the primary provider; unwraps with whichever provider owns the
 * envelope's key id. Lets data wrapped by local KEKs stay readable after
 * switching to KMS until `scripts/rewrap-credentials` has migrated it.
 */
export class CompositeKeyEncryptionKeyProvider implements KeyEncryptionKeyProvider {
  constructor(
    private readonly primary: KeyEncryptionKeyProvider & { has(keyId: string): boolean },
    private readonly fallback?: KeyEncryptionKeyProvider & { has(keyId: string): boolean },
  ) {
    if (fallback && primary.has(fallback.primaryKeyId)) {
      throw new Error('KMS and local key-encryption key ids must not overlap');
    }
  }

  get primaryKeyId(): string {
    return this.primary.primaryKeyId;
  }

  has(keyId: string): boolean {
    return this.primary.has(keyId) || !!this.fallback?.has(keyId);
  }

  wrap(dataKey: Buffer, associatedData: string) {
    return this.primary.wrap(dataKey, associatedData);
  }

  unwrap(keyId: string, wrapped: Buffer, associatedData: string) {
    if (this.primary.has(keyId)) return this.primary.unwrap(keyId, wrapped, associatedData);
    if (this.fallback?.has(keyId)) return this.fallback.unwrap(keyId, wrapped, associatedData);
    return Promise.reject(new SecretDecryptionError());
  }
}

export interface KeyEncryptionKeyConfig {
  KEK_PROVIDER: 'local' | 'aws-kms';
  CREDENTIALS_KEKS?: string | undefined;
  AWS_KMS_KEYS?: string | undefined;
  AWS_REGION?: string | undefined;
}

/**
 * Builds the configured provider. `aws-kms` loads the AWS SDK lazily (it is
 * only needed when KMS is used) and keeps local KEKs, if configured, for
 * unwrapping legacy envelopes.
 */
export async function createKeyEncryptionKeyProvider(
  config: KeyEncryptionKeyConfig,
  kmsClient?: KmsClientLike,
): Promise<KeyEncryptionKeyProvider> {
  const local = config.CREDENTIALS_KEKS
    ? LocalKeyEncryptionKeyProvider.fromKeyring(config.CREDENTIALS_KEKS)
    : undefined;
  if (config.KEK_PROVIDER === 'local') {
    if (!local) throw new Error('CREDENTIALS_KEKS is required with KEK_PROVIDER=local');
    return local;
  }
  if (!config.AWS_KMS_KEYS) throw new Error('AWS_KMS_KEYS is required with KEK_PROVIDER=aws-kms');
  const { primary, keys } = parseKmsKeyMap(config.AWS_KMS_KEYS);
  let client = kmsClient;
  if (!client) {
    const { KMSClient, EncryptCommand, DecryptCommand } = await import('@aws-sdk/client-kms');
    // Credentials come from the default AWS chain (instance/task role), never from configuration.
    const sdk = new KMSClient(config.AWS_REGION ? { region: config.AWS_REGION } : {});
    client = {
      encrypt: (input) => sdk.send(new EncryptCommand(input)),
      decrypt: (input) => sdk.send(new DecryptCommand(input)),
    };
  }
  return new CompositeKeyEncryptionKeyProvider(
    new KmsKeyEncryptionKeyProvider(client, keys, primary),
    local,
  );
}
