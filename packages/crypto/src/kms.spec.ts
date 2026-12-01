import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  CompositeKeyEncryptionKeyProvider,
  EnvelopeCipher,
  type KmsClientLike,
  KmsKeyEncryptionKeyProvider,
  LocalKeyEncryptionKeyProvider,
  SecretDecryptionError,
  createKeyEncryptionKeyProvider,
  parseKmsKeyMap,
} from './index';

const ARN = 'arn:aws:kms:eu-central-1:123456789012:key/0f0e0d0c-aaaa-bbbb-cccc-000000000001';
const ARN2 = 'arn:aws:kms:eu-central-1:123456789012:key/0f0e0d0c-aaaa-bbbb-cccc-000000000002';

/** In-memory stand-in for AWS KMS: AES-GCM per key, encryption context as AAD. */
function fakeKms() {
  const keys = new Map<string, Buffer>([
    [ARN, randomBytes(32)],
    [ARN2, randomBytes(32)],
  ]);
  const calls: string[] = [];
  const aad = (ctx: Record<string, string>) =>
    Buffer.from(JSON.stringify(Object.entries(ctx).sort()));
  const invalid = () => Object.assign(new Error('invalid'), { name: 'InvalidCiphertextException' });
  const client: KmsClientLike = {
    async encrypt({ KeyId, Plaintext, EncryptionContext }) {
      calls.push(`encrypt:${KeyId}`);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', keys.get(KeyId)!, iv);
      cipher.setAAD(aad(EncryptionContext));
      const body = Buffer.concat([cipher.update(Plaintext), cipher.final()]);
      return {
        CiphertextBlob: Buffer.concat([
          Buffer.from(KeyId.slice(-1)),
          iv,
          cipher.getAuthTag(),
          body,
        ]),
      };
    },
    async decrypt({ KeyId, CiphertextBlob, EncryptionContext }) {
      calls.push(`decrypt:${KeyId}`);
      const blob = Buffer.from(CiphertextBlob);
      if (blob.subarray(0, 1).toString() !== KeyId.slice(-1)) throw invalid();
      try {
        const d = createDecipheriv('aes-256-gcm', keys.get(KeyId)!, blob.subarray(1, 13));
        d.setAAD(aad(EncryptionContext));
        d.setAuthTag(blob.subarray(13, 29));
        return { Plaintext: Buffer.concat([d.update(blob.subarray(29)), d.final()]) };
      } catch {
        throw invalid();
      }
    },
  };
  return { client, calls };
}

describe('KMS key-encryption keys', () => {
  it('parses key maps and rejects malformed entries', () => {
    expect(parseKmsKeyMap(`kms2=${ARN2},kms1=${ARN}`)).toEqual({
      primary: 'kms2',
      keys: { kms2: ARN2, kms1: ARN },
    });
    expect(parseKmsKeyMap('k=alias/sep-credentials').keys.k).toBe('alias/sep-credentials');
    expect(() => parseKmsKeyMap('kms1:arn')).toThrow();
    expect(() => parseKmsKeyMap(`kms1=${ARN},kms1=${ARN2}`)).toThrow(/duplicate/);
    expect(() => parseKmsKeyMap('kms1=https://evil.example/key')).toThrow();
  });

  it('round-trips through KMS and binds the wrapped key to its row', async () => {
    const { client, calls } = fakeKms();
    const cipher = new EnvelopeCipher(
      new KmsKeyEncryptionKeyProvider(client, { kms1: ARN }, 'kms1'),
    );
    const { envelope, kekId } = await cipher.encrypt(
      's3cr3t-token',
      'integration-credential:t1:c1',
    );
    expect(kekId).toBe('kms1');
    expect(envelope).not.toContain('s3cr3t');
    expect(await cipher.decrypt(envelope, 'integration-credential:t1:c1')).toBe('s3cr3t-token');
    await expect(cipher.decrypt(envelope, 'integration-credential:t2:c1')).rejects.toBeInstanceOf(
      SecretDecryptionError,
    );
    expect(calls.every((c) => c.endsWith(ARN))).toBe(true);
  });

  it('propagates retryable KMS failures instead of reporting tampering', async () => {
    const { client } = fakeKms();
    const provider = new KmsKeyEncryptionKeyProvider(
      {
        ...client,
        decrypt: () =>
          Promise.reject(Object.assign(new Error('slow down'), { name: 'ThrottlingException' })),
      },
      { kms1: ARN },
      'kms1',
    );
    const { wrapped } = await new KmsKeyEncryptionKeyProvider(client, { kms1: ARN }, 'kms1').wrap(
      randomBytes(32),
      'x',
    );
    await expect(provider.unwrap('kms1', wrapped, 'x')).rejects.toThrow('slow down');
  });

  it('keeps legacy local envelopes readable after switching to KMS', async () => {
    const { client } = fakeKms();
    const keyring = `old:${randomBytes(32).toString('hex')}`;
    const legacy = await new EnvelopeCipher(
      LocalKeyEncryptionKeyProvider.fromKeyring(keyring),
    ).encrypt('legacy', 'ad');
    const provider = await createKeyEncryptionKeyProvider(
      { KEK_PROVIDER: 'aws-kms', AWS_KMS_KEYS: `kms1=${ARN}`, CREDENTIALS_KEKS: keyring },
      client,
    );
    const cipher = new EnvelopeCipher(provider);
    expect(provider.primaryKeyId).toBe('kms1');
    expect(await cipher.decrypt(legacy.envelope, 'ad')).toBe('legacy');
    const fresh = await cipher.encrypt('new', 'ad');
    expect(fresh.kekId).toBe('kms1');
    expect(await cipher.decrypt(fresh.envelope, 'ad')).toBe('new');
  });

  it('validates provider configuration', async () => {
    await expect(createKeyEncryptionKeyProvider({ KEK_PROVIDER: 'local' })).rejects.toThrow(
      /CREDENTIALS_KEKS/,
    );
    await expect(createKeyEncryptionKeyProvider({ KEK_PROVIDER: 'aws-kms' })).rejects.toThrow(
      /AWS_KMS_KEYS/,
    );
    const { client } = fakeKms();
    const local = LocalKeyEncryptionKeyProvider.fromKeyring(
      `kms1:${randomBytes(32).toString('hex')}`,
    );
    expect(
      () =>
        new CompositeKeyEncryptionKeyProvider(
          new KmsKeyEncryptionKeyProvider(client, { kms1: ARN }, 'kms1'),
          local,
        ),
    ).toThrow(/overlap/);
  });
});
