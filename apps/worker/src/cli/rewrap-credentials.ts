/**
 * Re-wraps every stored credential envelope whose key-encryption key is not
 * the current primary (KEK rotation, local -> KMS migration; ADR-0021).
 * Dry run by default; `--apply` writes. Each row is decrypted and re-encrypted
 * with its own associated data and updated only if it did not change meanwhile.
 *
 *   docker compose exec worker node apps/worker/dist/cli/rewrap-credentials.js [--apply] [--verify]
 *
 * Output is counts only — never secrets or envelopes.
 */
import { parseEnv } from '@sep/configuration';
import { EnvelopeCipher, SecretDecryptionError, createKeyEncryptionKeyProvider } from '@sep/crypto';
import { PrismaClient, withDbContext } from '@sep/database';
import { gitInstanceCredentialAad } from '@sep/forgejo';
import { workerConfigSchema } from '../config/worker-config';
import { credentialAad, webhookSecretAad } from '../jobs/integrations/integration-runtime';

interface Counts {
  scanned: number;
  stale: number;
  rewrapped: number;
  conflicts: number;
  /** Envelopes that do not decrypt with the configured keys (left untouched). */
  undecryptable: number;
  keyIds: Record<string, number>;
}

const keyIdOf = (envelope: string): string | undefined => envelope.split(':')[1];

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  // --verify also decrypts envelopes that already use the primary key.
  const verify = process.argv.includes('--verify');
  const config = parseEnv(workerConfigSchema);
  const cipher = new EnvelopeCipher(await createKeyEncryptionKeyProvider(config));
  const primary = cipher.primaryKeyId;
  const prisma = new PrismaClient({ datasourceUrl: config.DATABASE_URL });
  const counts: Record<string, Counts> = {
    integrationCredentials: {
      scanned: 0,
      stale: 0,
      rewrapped: 0,
      conflicts: 0,
      undecryptable: 0,
      keyIds: {},
    },
    webhookSecrets: {
      scanned: 0,
      stale: 0,
      rewrapped: 0,
      conflicts: 0,
      undecryptable: 0,
      keyIds: {},
    },
    gitInstanceCredentials: {
      scanned: 0,
      stale: 0,
      rewrapped: 0,
      conflicts: 0,
      undecryptable: 0,
      keyIds: {},
    },
  };

  async function rewrap(
    bucket: Counts,
    envelope: string,
    aad: string,
    write: (next: string, kekId: string) => Promise<number>,
  ): Promise<void> {
    bucket.scanned += 1;
    const keyId = keyIdOf(envelope) ?? '?';
    bucket.keyIds[keyId] = (bucket.keyIds[keyId] ?? 0) + 1;
    const stale = keyId !== primary;
    if (!stale && !verify) return;
    if (stale) bucket.stale += 1;
    let plaintext: string;
    try {
      plaintext = await cipher.decrypt(envelope, aad);
    } catch (error) {
      if (!(error instanceof SecretDecryptionError)) throw error;
      bucket.undecryptable += 1;
      return;
    }
    if (!apply || !stale) return;
    const next = await cipher.encrypt(plaintext, aad);
    if ((await write(next.envelope, next.kekId)) === 1) bucket.rewrapped += 1;
    else bucket.conflicts += 1;
  }

  try {
    let after: string | null = null;
    for (;;) {
      const page: { tenant_id: string }[] = await withDbContext(
        prisma,
        {},
        (tx) =>
          tx.$queryRaw<
            { tenant_id: string }[]
          >`SELECT tenant_id FROM app_tenant_ids(${after}::uuid, 500)`,
      );
      for (const { tenant_id: tenantId } of page) {
        await withDbContext(prisma, { tenantId }, async (tx) => {
          for (const row of await tx.integrationCredential.findMany({ where: { tenantId } })) {
            await rewrap(
              counts.integrationCredentials!,
              row.ciphertext,
              credentialAad(tenantId, row.integrationId, row.kind),
              async (next, kekId) =>
                (
                  await tx.integrationCredential.updateMany({
                    where: { id: row.id, ciphertext: row.ciphertext },
                    data: { ciphertext: next, kekId, rotatedAt: new Date() },
                  })
                ).count,
            );
          }
          for (const row of await tx.webhookSubscription.findMany({
            where: { tenantId },
            select: { id: true, secretCiphertext: true },
          })) {
            await rewrap(
              counts.webhookSecrets!,
              row.secretCiphertext,
              webhookSecretAad(tenantId, row.id),
              async (next) =>
                (
                  await tx.webhookSubscription.updateMany({
                    where: { id: row.id, secretCiphertext: row.secretCiphertext },
                    data: { secretCiphertext: next },
                  })
                ).count,
            );
          }
        });
      }
      if (page.length < 500) break;
      after = page[page.length - 1]!.tenant_id;
    }
    for (const row of await prisma.gitInstanceCredential.findMany()) {
      await rewrap(
        counts.gitInstanceCredentials!,
        row.ciphertext,
        gitInstanceCredentialAad(row.gitInstanceId),
        async (next, kekId) =>
          (
            await prisma.gitInstanceCredential.updateMany({
              where: { id: row.id, ciphertext: row.ciphertext },
              data: { ciphertext: next, kekId, rotatedAt: new Date() },
            })
          ).count,
      );
    }
    process.stdout.write(
      `${JSON.stringify({ mode: apply ? 'apply' : 'dry-run', primary, counts })}\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Error names only: messages could quote data in edge cases.
  process.stderr.write(`rewrap failed: ${error instanceof Error ? error.name : 'unknown error'}\n`);
  process.exit(1);
});
