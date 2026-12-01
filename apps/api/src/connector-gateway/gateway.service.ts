import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { hashToken } from '@sep/crypto';
import {
  ConnectorHealth,
  ConnectorJobStatus,
  ConnectorJobType,
  ConnectorStatus,
  DeploymentStatus,
  IntegrationHealth,
  Prisma,
  TenantStatus,
  setConnectorLookup,
  setDbContext,
  type ConnectorJob,
  type DbTransaction,
} from '@sep/database';
import {
  DeploymentJobName,
  QueueName,
  WebhookEventType,
  createJobEnvelope,
} from '@sep/shared-types';
import type { Queue } from 'bullmq';
import { DatabaseService } from '../infrastructure/database/database.service';
import { AuditAction, AuditService } from '../modules/audit/audit.service';
import { WebhookEventsService } from '../modules/webhooks/webhook-events.service';
import { ConnectorCa, CsrRejectedError } from './ca.service';
import type { ConnectorPrincipal } from './connector-identity.guard';
import { GATEWAY_CONFIG, type GatewayConfig } from './gateway-config';
import type { EnrollRequest, HeartbeatRequest, JobResult } from './schemas';

export const CONNECTOR_CA = Symbol('CONNECTOR_CA');

const DEPLOYMENT_JOB_TYPES: ConnectorJobType[] = [
  ConnectorJobType.RULE_DEPLOY,
  ConnectorJobType.RULE_DELETE,
];

/** Connector gateway operations (ADR-0016). Every write is tenant-scoped after identification. */
@Injectable()
export class GatewayService {
  private readonly logger = new Logger(GatewayService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly webhooks: WebhookEventsService,
    @Inject(CONNECTOR_CA) private readonly ca: ConnectorCa,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
    @InjectQueue(QueueName.DEPLOYMENT) private readonly deployments: Queue,
  ) {}

  async enroll(request: EnrollRequest, ipAddress: string | null) {
    const tokenHash = hashToken(request.token);
    const instanceId = randomUUID();
    const failure = () => new UnauthorizedException('Enrollment failed');
    const result = await this.db.context({ tenantId: null, userId: null }, async (tx) => {
      await setConnectorLookup(tx, { enrollmentTokenHash: tokenHash });
      const token = await tx.connectorEnrollmentToken.findUnique({ where: { tokenHash } });
      if (!token || token.usedAt || token.expiresAt.getTime() <= Date.now()) throw failure();
      await setDbContext(tx, { tenantId: token.tenantId, userId: null });
      const connector = await tx.connector.findUnique({
        where: { tenantId_id: { tenantId: token.tenantId, id: token.connectorId } },
        select: {
          id: true,
          status: true,
          organizationId: true,
          organization: { select: { tenant: { select: { status: true } } } },
        },
      });
      if (
        !connector ||
        connector.status !== ConnectorStatus.ACTIVE ||
        connector.organization.tenant.status !== TenantStatus.ACTIVE
      ) {
        throw failure();
      }
      let issued;
      try {
        issued = await this.ca.issueClientCertificate(
          request.csr,
          { tenantId: token.tenantId, connectorId: connector.id, instanceId },
          this.config.CONNECTOR_CERT_TTL_HOURS,
        );
      } catch (error) {
        if (error instanceof CsrRejectedError) throw new BadRequestException(error.message);
        throw error;
      }
      await tx.connectorInstance.create({
        data: {
          id: instanceId,
          tenantId: token.tenantId,
          connectorId: connector.id,
          hostname: request.hostname,
          certSerial: issued.serialHex,
          certFingerprint: issued.fingerprint,
          certNotAfter: issued.notAfter,
          agentVersion: request.agentVersion,
          os: request.os,
          arch: request.arch,
        },
      });
      // Single use, also under concurrency.
      const consumed = await tx.connectorEnrollmentToken.updateMany({
        where: { tenantId: token.tenantId, id: token.id, usedAt: null },
        data: { usedAt: new Date(), usedByInstanceId: instanceId },
      });
      if (consumed.count !== 1) throw failure();
      await this.audit.record(
        tx,
        {
          tenantId: token.tenantId,
          actorUserId: null,
          action: AuditAction.CONNECTOR_INSTANCE_ENROLLED,
          targetType: 'connector_instance',
          targetId: instanceId,
          metadata: {
            connectorId: connector.id,
            tokenId: token.id,
            certSerial: issued.serialHex,
            hostname: request.hostname,
          },
        },
        { requestId: randomUUID(), ipAddress },
      );
      return issued;
    });
    return {
      instanceId,
      certificate: result.pem,
      caCertificate: this.ca.caPem,
      notAfter: result.notAfter.toISOString(),
      renewAfter: renewAfter(result.notBefore, result.notAfter).toISOString(),
      heartbeatIntervalSeconds: this.config.CONNECTOR_HEARTBEAT_SECONDS,
    };
  }

  async renew(principal: ConnectorPrincipal, csr: string) {
    let issued;
    try {
      issued = await this.ca.issueClientCertificate(
        csr,
        {
          tenantId: principal.tenantId,
          connectorId: principal.connectorId,
          instanceId: principal.instanceId,
        },
        this.config.CONNECTOR_CERT_TTL_HOURS,
      );
    } catch (error) {
      if (error instanceof CsrRejectedError) throw new BadRequestException(error.message);
      throw error;
    }
    await this.db.tenant(principal.tenantId, null, async (tx) => {
      await tx.connectorInstance.update({
        where: { tenantId_id: { tenantId: principal.tenantId, id: principal.instanceId } },
        data: {
          certSerial: issued.serialHex,
          certFingerprint: issued.fingerprint,
          certNotAfter: issued.notAfter,
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId: principal.tenantId,
          actorUserId: null,
          action: AuditAction.CONNECTOR_CERTIFICATE_RENEWED,
          targetType: 'connector_instance',
          targetId: principal.instanceId,
          metadata: { certSerial: issued.serialHex },
        },
        null,
      );
    });
    return {
      certificate: issued.pem,
      caCertificate: this.ca.caPem,
      notAfter: issued.notAfter.toISOString(),
      renewAfter: renewAfter(issued.notBefore, issued.notAfter).toISOString(),
    };
  }

  async heartbeat(principal: ConnectorPrincipal, body: HeartbeatRequest) {
    const now = new Date();
    const transition = await this.db.tenant(principal.tenantId, null, async (tx) => {
      await tx.connectorInstance.update({
        where: { tenantId_id: { tenantId: principal.tenantId, id: principal.instanceId } },
        data: {
          lastHeartbeatAt: now,
          agentVersion: body.agentVersion,
          os: body.os,
          arch: body.arch,
          integrationHealth: body.integrations.map((i) => ({
            integrationId: i.integrationId,
            healthy: i.healthy,
            errorCode: i.errorCode ?? null,
            checkedAt: now.toISOString(),
          })),
        },
      });
      // Only integrations bound to this connector may be updated by it.
      for (const item of body.integrations) {
        await tx.integration.updateMany({
          where: {
            tenantId: principal.tenantId,
            id: item.integrationId,
            connectorId: principal.connectorId,
          },
          data: {
            health: item.healthy ? IntegrationHealth.HEALTHY : IntegrationHealth.UNHEALTHY,
            healthCheckedAt: now,
          },
        });
      }
      const connector = await tx.connector.findUniqueOrThrow({
        where: { tenantId_id: { tenantId: principal.tenantId, id: principal.connectorId } },
        select: { health: true },
      });
      const next = body.integrations.some((i) => !i.healthy)
        ? ConnectorHealth.DEGRADED
        : ConnectorHealth.ONLINE;
      await tx.connector.update({
        where: { tenantId_id: { tenantId: principal.tenantId, id: principal.connectorId } },
        data: {
          lastSeenAt: now,
          ...(connector.health !== next ? { health: next, healthChangedAt: now } : {}),
        },
      });
      return { previous: connector.health, next };
    });
    if (
      transition.previous === ConnectorHealth.OFFLINE ||
      transition.previous === ConnectorHealth.PENDING
    ) {
      await this.webhooks.emit({
        tenantId: principal.tenantId,
        organizationId: principal.organizationId,
        type: WebhookEventType.CONNECTOR_ONLINE,
        correlationId: randomUUID(),
        data: {
          connectorId: principal.connectorId,
          instanceId: principal.instanceId,
          health: transition.next,
        },
      });
    }
    const renewAt =
      principal.certNotAfter.getTime() - (this.config.CONNECTOR_CERT_TTL_HOURS * 3600_000) / 2;
    return {
      serverTime: now.toISOString(),
      renewRequired: Date.now() >= renewAt,
      heartbeatIntervalSeconds: this.config.CONNECTOR_HEARTBEAT_SECONDS,
      updateAvailable: Boolean(this.config.CONNECTOR_UPDATE_MANIFEST),
    };
  }

  /** Leases queued jobs of this connector (FOR UPDATE SKIP LOCKED: safe with several instances). */
  async lease(principal: ConnectorPrincipal, max: number) {
    const leaseExpiresAt = new Date(Date.now() + this.config.CONNECTOR_JOB_LEASE_SECONDS * 1000);
    const leased = await this.db.tenant(principal.tenantId, null, async (tx) => {
      const ids = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM connector_jobs
         WHERE tenant_id = ${principal.tenantId}::uuid
           AND connector_id = ${principal.connectorId}::uuid
           AND status = 'QUEUED'
         ORDER BY created_at, id
         LIMIT ${max}
         FOR UPDATE SKIP LOCKED`;
      const jobs: ConnectorJob[] = [];
      for (const { id } of ids) {
        const job = await tx.connectorJob.update({
          where: { tenantId_id: { tenantId: principal.tenantId, id } },
          data: {
            status: ConnectorJobStatus.LEASED,
            leasedByInstanceId: principal.instanceId,
            leaseExpiresAt,
            attempts: { increment: 1 },
          },
        });
        if (job.deploymentId && DEPLOYMENT_JOB_TYPES.includes(job.type)) {
          await this.markDeploymentRunning(tx, principal, job);
        }
        jobs.push(job);
      }
      return jobs;
    });
    return {
      jobs: leased.map((job) => ({
        id: job.id,
        type: job.type,
        integrationId: job.integrationId,
        attempt: job.attempts,
        leaseExpiresAt: leaseExpiresAt.toISOString(),
        payload: job.payload,
      })),
    };
  }

  async result(principal: ConnectorPrincipal, jobId: string, result: JobResult) {
    const job = await this.db.tenant(principal.tenantId, null, async (tx) => {
      await tx.$queryRaw`SELECT id FROM connector_jobs WHERE tenant_id = ${principal.tenantId}::uuid AND id = ${jobId}::uuid FOR UPDATE`;
      const row = await tx.connectorJob.findFirst({
        where: { tenantId: principal.tenantId, id: jobId, connectorId: principal.connectorId },
      });
      if (!row) throw new NotFoundException();
      if (
        row.status !== ConnectorJobStatus.LEASED ||
        row.leasedByInstanceId !== principal.instanceId
      ) {
        throw new ConflictException('Job is not leased by this instance');
      }
      const failed = result.status === 'failed';
      const retry = failed && result.retryable === true && row.attempts < row.maxAttempts;
      const updated = await tx.connectorJob.update({
        where: { tenantId_id: { tenantId: principal.tenantId, id: jobId } },
        data: retry
          ? {
              status: ConnectorJobStatus.QUEUED,
              leasedByInstanceId: null,
              leaseExpiresAt: null,
              errorCode: result.errorCode ?? 'connector.failed',
            }
          : {
              status: failed ? ConnectorJobStatus.FAILED : ConnectorJobStatus.SUCCEEDED,
              result: result as Prisma.InputJsonObject,
              errorCode: failed ? (result.errorCode ?? 'connector.failed') : null,
              completedAt: new Date(),
            },
      });
      if (row.type === ConnectorJobType.INTEGRATION_HEALTH && !retry) {
        const healthy = !failed && result.health?.healthy === true;
        await tx.integration.updateMany({
          where: {
            tenantId: principal.tenantId,
            id: row.integrationId,
            connectorId: principal.connectorId,
          },
          data: {
            health: healthy ? IntegrationHealth.HEALTHY : IntegrationHealth.UNHEALTHY,
            healthCheckedAt: new Date(),
          },
        });
        await tx.integrationEvent.create({
          data: {
            tenantId: principal.tenantId,
            integrationId: row.integrationId,
            type: 'health.checked',
            data: {
              healthy,
              errorCode: result.health?.errorCode ?? result.errorCode ?? null,
              via: 'connector',
              instanceId: principal.instanceId,
            },
          },
        });
      }
      return { updated, retry };
    });
    if (job.updated.deploymentId && DEPLOYMENT_JOB_TYPES.includes(job.updated.type) && !job.retry) {
      await this.deployments.add(
        DeploymentJobName.FINALIZE,
        createJobEnvelope({
          correlationId: randomUUID(),
          tenantId: principal.tenantId,
          payload: { deploymentId: job.updated.deploymentId, connectorJobId: job.updated.id },
        }),
        { jobId: `finalize-${job.updated.id}` },
      );
    }
    return { id: jobId, status: job.updated.status };
  }

  /** Non-secret configuration of the integrations executed by this connector. */
  async integrations(principal: ConnectorPrincipal) {
    const rows = await this.db.tenant(principal.tenantId, null, (tx) =>
      tx.integration.findMany({
        where: {
          tenantId: principal.tenantId,
          connectorId: principal.connectorId,
          status: 'ACTIVE',
        },
        select: { id: true, provider: true, config: true },
        orderBy: { createdAt: 'asc' },
        take: 100,
      }),
    );
    return { integrations: rows };
  }

  updateManifest() {
    if (!this.config.CONNECTOR_UPDATE_MANIFEST) return { available: false };
    try {
      return {
        available: true,
        manifest: JSON.parse(this.config.CONNECTOR_UPDATE_MANIFEST) as unknown,
      };
    } catch {
      this.logger.error('CONNECTOR_UPDATE_MANIFEST is not valid JSON');
      return { available: false };
    }
  }

  private async markDeploymentRunning(
    tx: DbTransaction,
    principal: ConnectorPrincipal,
    job: ConnectorJob,
  ) {
    const updated = await tx.deployment.updateMany({
      where: {
        tenantId: principal.tenantId,
        id: job.deploymentId ?? '',
        status: DeploymentStatus.QUEUED,
      },
      data: { status: DeploymentStatus.RUNNING, startedAt: new Date(), attempts: { increment: 1 } },
    });
    if (updated.count > 0) {
      await tx.deploymentLog.create({
        data: {
          tenantId: principal.tenantId,
          deploymentId: job.deploymentId ?? '',
          level: 'info',
          event: 'deployment.running',
          message: 'Leased by connector instance',
          data: { connectorJobId: job.id, instanceId: principal.instanceId },
        },
      });
    }
  }
}

function renewAfter(notBefore: Date, notAfter: Date): Date {
  return new Date(notBefore.getTime() + (notAfter.getTime() - notBefore.getTime()) / 2);
}
