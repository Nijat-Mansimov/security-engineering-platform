/**
 * Rebuilds the search documents of every repository from PostgreSQL (after a
 * restore: OpenSearch is
 * derived data, ADR-0021). Runs inside the worker image:
 *   docker compose exec worker node apps/worker/dist/cli/reindex-search.js
 */
import { randomUUID } from 'node:crypto';
import { parseEnv, toRedisConnection } from '@sep/configuration';
import { PrismaClient, withDbContext } from '@sep/database';
import { DetectionJobName, QUEUE_PREFIX, QueueName, createJobEnvelope } from '@sep/shared-types';
import { Queue } from 'bullmq';
import { workerConfigSchema } from '../config/worker-config';

async function main(): Promise<void> {
  const config = parseEnv(workerConfigSchema);
  const prisma = new PrismaClient({ datasourceUrl: config.DATABASE_URL });
  const queue = new Queue(QueueName.DETECTION, {
    connection: toRedisConnection(config),
    prefix: QUEUE_PREFIX,
  });
  const correlationId = `reindex-${randomUUID()}`;
  let after: string | null = null;
  let queued = 0;
  try {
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
        const repositories = await withDbContext(prisma, { tenantId }, (tx) =>
          tx.repository.findMany({ where: { tenantId }, select: { id: true } }),
        );
        for (const repository of repositories) {
          await queue.add(
            DetectionJobName.SYNC_REPOSITORY_SEARCH,
            createJobEnvelope({
              correlationId,
              tenantId,
              payload: { repositoryId: repository.id, reason: 'reindex' },
            }),
            { jobId: `reindex-${repository.id}-${Date.now()}` },
          );
          queued += 1;
        }
      }
      if (page.length < 500) break;
      after = page[page.length - 1]!.tenant_id;
    }
    process.stdout.write(`${JSON.stringify({ queued, correlationId })}\n`);
  } finally {
    await queue.close();
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `reindex failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
