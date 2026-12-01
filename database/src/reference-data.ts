import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';

export const ATTACK_DATASET = 'mitre-attack-enterprise';

export interface AttackCatalogFile {
  source: string;
  version: string;
  sourceUrl: string;
  sourceSha256: string;
  tactics: { id: string; shortName: string; name: string; order: number }[];
  techniques: {
    id: string;
    name: string;
    parentId: string | null;
    tactics: string[];
    platforms: string[];
  }[];
}

export function readAttackCatalogFile(
  path = join(__dirname, '..', 'seeds', 'mitre', 'enterprise-attack.json'),
): AttackCatalogFile {
  return JSON.parse(readFileSync(path, 'utf8')) as AttackCatalogFile;
}

/**
 * Loads the ATT&CK catalogue if its version/hash changed. Runs as the
 * migration role (the runtime role has read-only access to reference data).
 */
export async function seedAttackCatalog(
  db: PrismaClient,
  file = readAttackCatalogFile(),
): Promise<'loaded' | 'unchanged'> {
  const current = await db.referenceDataVersion.findUnique({ where: { name: ATTACK_DATASET } });
  if (current?.version === file.version && current.sourceSha256 === file.sourceSha256)
    return 'unchanged';
  await db.$transaction(async (tx) => {
    await tx.mitreTechnique.deleteMany({});
    await tx.mitreTactic.deleteMany({});
    await tx.mitreTactic.createMany({
      data: file.tactics.map((t) => ({
        id: t.id,
        shortName: t.shortName,
        name: t.name,
        sortOrder: t.order,
      })),
    });
    await tx.mitreTechnique.createMany({
      data: file.techniques.map((t) => ({
        id: t.id,
        name: t.name,
        parentId: t.parentId,
        tactics: t.tactics,
        platforms: t.platforms,
      })),
    });
    await tx.referenceDataVersion.upsert({
      where: { name: ATTACK_DATASET },
      create: { name: ATTACK_DATASET, version: file.version, sourceSha256: file.sourceSha256 },
      update: { version: file.version, sourceSha256: file.sourceSha256, loadedAt: new Date() },
    });
  });
  return 'loaded';
}

/** Catalogue data for validation (shape of @sep/detection AttackCatalogData). */
export async function loadAttackCatalogData(
  db: Pick<PrismaClient, 'mitreTactic' | 'mitreTechnique' | 'referenceDataVersion'>,
) {
  const [version, tactics, techniques] = await Promise.all([
    db.referenceDataVersion.findUnique({ where: { name: ATTACK_DATASET } }),
    db.mitreTactic.findMany({ orderBy: { sortOrder: 'asc' } }),
    db.mitreTechnique.findMany({ select: { id: true, name: true, tactics: true } }),
  ]);
  return {
    version: version?.version ?? 'unknown',
    tactics: tactics.map((t) => ({ id: t.id, shortName: t.shortName, name: t.name })),
    techniques,
  };
}
