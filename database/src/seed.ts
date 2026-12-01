/* Seed step executed by the migrate container after `prisma migrate deploy`. */
import { PrismaClient } from '@prisma/client';
import { seedAttackCatalog } from './reference-data';

async function main(): Promise<void> {
  const db = new PrismaClient();
  try {
    const result = await seedAttackCatalog(db);
    process.stdout.write(`MITRE ATT&CK catalogue: ${result}\n`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`Seed failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
