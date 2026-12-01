import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ConnectorHealth,
  ConnectorJobStatus,
  ConnectorJobType,
  IntegrationExecutionMode,
  IntegrationHealth,
  withDbContext,
} from '@sep/database';
import { WebhookEventType } from '@sep/shared-types';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/worker-config';
import { PrismaService } from '../../infrastructure/infrastructure.module';
import { DeploymentRunner } from '../deployments/deployment-runner';
import {
  IntegrationRuntime,
  WebhookEmitter,
  classifyFailure,
  workerAudit,
} from '../integrations/integration-runtime';

/**
 * Connector health monitoring (ADR-0016): connectors without a heartbeat
 * become OFFLINE; expired job leases are retried or failed. Cross-tenant
 * discovery goes through narrow SECURITY DEFINER functions; every change is
 * made inside the owning tenant's RLS context.
 */
@Injectable()
export class ConnectorMonitor {
  private readonly logger = new Logger(ConnectorMonitor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runtime: IntegrationRuntime,
    private readonly webhooks: WebhookEmitter,
    private readonly deployments: DeploymentRunner,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
  ) {}

  async run(): Promise<{ offline: number; requeued: number; failed: number }> {
    const correlationId = `connector-monitor-${randomUUID()}`;
    const staleSeconds = this.config.CONNECTOR_OFFLINE_AFTER_SECONDS;
    const stale = await withDbContext(
      this.prisma,
      {},
      (tx) =>
        tx.$queryRaw<
          { tenant_id: string; connector_id: string }[]
        >`SELECT tenant_id, connector_id FROM app_stale_connectors(${staleSeconds}::int)`,
    );
    let offline = 0;
    for (const row of stale) {
      const cutoff = new Date(Date.now() - staleSeconds * 1000);
      const connector = await withDbContext(
        this.prisma,
        { tenantId: row.tenant_id },
        async (tx) => {
          const updated = await tx.connector.updateMany({
            where: {
              tenantId: row.tenant_id,
              id: row.connector_id,
              health: { in: [ConnectorHealth.ONLINE, ConnectorHealth.DEGRADED] },
              OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: cutoff } }],
            },
            data: { health: ConnectorHealth.OFFLINE, healthChangedAt: new Date() },
          });
          if (updated.count === 0) return null;
          return tx.connector.findUnique({
            where: { tenantId_id: { tenantId: row.tenant_id, id: row.connector_id } },
            select: { organizationId: true, lastSeenAt: true },
          });
        },
      );
      if (!connector) continue;
      offline += 1;
      await workerAudit(
        this.prisma,
        row.tenant_id,
        'connector.offline',
        'connector',
        row.connector_id,
        { staleSeconds },
        correlationId,
      );
      await this.webhooks.emit({
        tenantId: row.tenant_id,
        organizationId: connector.organizationId,
        type: WebhookEventType.CONNECTOR_OFFLINE,
        correlationId,
        data: {
          connectorId: row.connector_id,
          lastSeenAt: connector.lastSeenAt?.toISOString() ?? null,
        },
      });
    }

    const expired = await withDbContext(
      this.prisma,
      {},
      (tx) =>
        tx.$queryRaw<
          { tenant_id: string; job_id: string }[]
        >`SELECT tenant_id, job_id FROM app_expired_connector_job_leases()`,
    );
    let requeued = 0;
    let failed = 0;
    for (const row of expired) {
      const outcome = await withDbContext(this.prisma, { tenantId: row.tenant_id }, async (tx) => {
        const job = await tx.connectorJob.findFirst({
          where: {
            tenantId: row.tenant_id,
            id: row.job_id,
            status: ConnectorJobStatus.LEASED,
            leaseExpiresAt: { lt: new Date() },
          },
        });
        if (!job) return null;
        if (job.attempts < job.maxAttempts) {
          await tx.connectorJob.update({
            where: { tenantId_id: { tenantId: row.tenant_id, id: job.id } },
            data: {
              status: ConnectorJobStatus.QUEUED,
              leasedByInstanceId: null,
              leaseExpiresAt: null,
              errorCode: 'connector.lease_expired',
            },
          });
          return { job, requeued: true };
        }
        await tx.connectorJob.update({
          where: { tenantId_id: { tenantId: row.tenant_id, id: job.id } },
          data: {
            status: ConnectorJobStatus.FAILED,
            errorCode: 'connector.lease_expired',
            completedAt: new Date(),
          },
        });
        return { job, requeued: false };
      });
      if (!outcome) continue;
      if (outcome.requeued) {
        requeued += 1;
        continue;
      }
      failed += 1;
      const { job } = outcome;
      if (
        job.deploymentId &&
        (job.type === ConnectorJobType.RULE_DEPLOY || job.type === ConnectorJobType.RULE_DELETE)
      ) {
        await this.deployments.finalizeFromConnector(
          row.tenant_id,
          job.deploymentId,
          job.id,
          correlationId,
        );
      }
    }
    if (offline || requeued || failed)
      this.logger.log({ offline, requeued, failed }, 'connector monitor');
    return { offline, requeued, failed };
  }

  /** Connection test of a DIRECT integration (requested through the API). */
  async checkIntegration(
    tenantId: string,
    integrationId: string,
    correlationId: string,
  ): Promise<string> {
    const integration = await withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.integration.findFirst({
        where: { tenantId, id: integrationId },
        include: { credential: true },
      }),
    );
    if (!integration || integration.executionMode !== IntegrationExecutionMode.DIRECT)
      return 'skipped';
    let healthy = false;
    let errorCode: string | null = null;
    try {
      const adapter = this.runtime.adapter(integration.provider);
      const result = await adapter.healthCheck(
        await this.runtime.context(integration, integration.credential),
      );
      healthy = result.healthy;
      errorCode = result.errorCode;
    } catch (error) {
      const failure = classifyFailure(error);
      if (!failure) throw error;
      errorCode = failure.code;
    }
    await withDbContext(this.prisma, { tenantId }, async (tx) => {
      await tx.integration.update({
        where: { tenantId_id: { tenantId, id: integrationId } },
        data: {
          health: healthy ? IntegrationHealth.HEALTHY : IntegrationHealth.UNHEALTHY,
          healthCheckedAt: new Date(),
        },
      });
      await tx.integrationEvent.create({
        data: {
          tenantId,
          integrationId,
          type: 'health.checked',
          data: { healthy, errorCode, via: 'direct', correlationId: correlationId.slice(0, 128) },
        },
      });
    });
    return healthy ? 'healthy' : `unhealthy:${errorCode}`;
  }
}
