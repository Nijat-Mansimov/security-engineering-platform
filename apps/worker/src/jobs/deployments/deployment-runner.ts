import { Injectable, Logger } from '@nestjs/common';
import {
  ConnectorJobStatus,
  DeploymentAction,
  DeploymentStatus,
  IntegrationExecutionMode,
  IntegrationStatus,
  RuleDeploymentStatus,
  withDbContext,
  type DbTransaction,
  type Deployment,
  type Prisma,
} from '@sep/database';
import { Capability, type RuleSeverityLevel, type RuleSnapshot } from '@sep/integration-sdk';
import { WebhookEventType } from '@sep/shared-types';
import { PrismaService } from '../../infrastructure/infrastructure.module';
import {
  IntegrationRuntime,
  WebhookEmitter,
  classifyFailure,
  workerAudit,
} from '../integrations/integration-runtime';

const FINAL: DeploymentStatus[] = [
  DeploymentStatus.SUCCEEDED,
  DeploymentStatus.FAILED,
  DeploymentStatus.REJECTED,
  DeploymentStatus.CANCELLED,
];

export class RetryableDeploymentError extends Error {}

export type Operation = 'deploy' | 'delete';

/** Same rule as the API: an empty rollback snapshot means "remove the rule". */
export function operationOf(d: Pick<Deployment, 'action' | 'queryText'>): Operation {
  if (d.action === DeploymentAction.UNDEPLOY) return 'delete';
  if (d.action === DeploymentAction.ROLLBACK && d.queryText.length === 0) return 'delete';
  return 'deploy';
}

export function snapshotOf(d: Deployment): RuleSnapshot {
  return {
    uid: d.ruleUid,
    name: d.ruleName,
    description: d.ruleDescription,
    severity: (d.ruleSeverity as RuleSeverityLevel | null) ?? null,
    dialect: d.dialect,
    query: d.queryText,
    commitSha: d.commitSha,
  };
}

/** What the executing side (adapter or connector agent) reported. */
export interface ExecutionReport {
  succeeded: boolean;
  errorCode: string | null;
  externalId: string | null;
  /** Target state observed after execution (null = not verifiable). */
  observed: { exists: boolean; contentMatches: boolean | null } | null;
  via: 'direct' | 'connector';
}

/**
 * Executes approved DIRECT deployments and finalizes every deployment
 * (ADR-0015): verification against the target, rule state, logs, audit and
 * webhooks. Idempotent: final deployments are never touched again.
 */
@Injectable()
export class DeploymentRunner {
  private readonly logger = new Logger(DeploymentRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runtime: IntegrationRuntime,
    private readonly webhooks: WebhookEmitter,
  ) {}

  async execute(
    tenantId: string,
    deploymentId: string,
    correlationId: string,
    lastAttempt: boolean,
  ): Promise<string> {
    const loaded = await withDbContext(this.prisma, { tenantId }, async (tx) => {
      const deployment = await tx.deployment.findFirst({ where: { tenantId, id: deploymentId } });
      if (!deployment) return null;
      const integration = await tx.integration.findFirst({
        where: { tenantId, id: deployment.integrationId },
        include: { credential: true },
      });
      return { deployment, integration };
    });
    if (!loaded) return 'skipped:not_found';
    const { deployment, integration } = loaded;
    if (FINAL.includes(deployment.status)) return 'skipped:final';
    if (deployment.status === DeploymentStatus.PENDING_APPROVAL) return 'skipped:not_approved';
    if (deployment.executionMode !== IntegrationExecutionMode.DIRECT) return 'skipped:connector';

    await withDbContext(this.prisma, { tenantId }, async (tx) => {
      const moved = await tx.deployment.updateMany({
        where: { tenantId, id: deploymentId, status: DeploymentStatus.QUEUED },
        data: { status: DeploymentStatus.RUNNING, startedAt: new Date() },
      });
      await tx.deployment.update({
        where: { tenantId_id: { tenantId, id: deploymentId } },
        data: { attempts: { increment: 1 } },
      });
      if (moved.count > 0)
        await log(
          tx,
          deployment,
          'info',
          'deployment.running',
          'Executing through the provider adapter',
          {},
        );
    });

    const fail = (code: string) =>
      this.finalize(tenantId, deploymentId, correlationId, {
        succeeded: false,
        errorCode: code,
        externalId: null,
        observed: null,
        via: 'direct',
      });

    if (!integration || integration.status !== IntegrationStatus.ACTIVE)
      return fail('integration.disabled');
    const operation = operationOf(deployment);
    if (deployment.action === DeploymentAction.DEPLOY) {
      const changed = await this.ruleChanged(tenantId, deployment);
      if (changed) return fail(changed);
    }

    try {
      const adapter = this.runtime.adapter(integration.provider);
      const ctx = await this.runtime.context(integration, integration.credential);
      const snapshot = snapshotOf(deployment);
      let externalId: string | null = null;
      if (operation === 'deploy') {
        if (
          adapter.descriptor.capabilities.includes(Capability.RULE_VALIDATE) &&
          adapter.validateRule
        ) {
          const validation = await adapter.validateRule(ctx, snapshot);
          if (!validation.valid) {
            await this.log(
              tenantId,
              deployment,
              'error',
              'deployment.validation_failed',
              'Target rejected the rule syntax',
              {
                messages: validation.messages.slice(0, 5).join(' | ').slice(0, 900),
              },
            );
            return fail('integration.rule_invalid');
          }
        }
        if (!adapter.deployRule) return fail('integration.capability_missing');
        const deployed = await adapter.deployRule(ctx, snapshot);
        externalId = deployed.externalId;
        await this.log(
          tenantId,
          deployment,
          'info',
          'deployment.applied',
          `Rule ${deployed.outcome} on target`,
          { externalId },
        );
      } else {
        if (!adapter.deleteRule) return fail('integration.capability_missing');
        const deleted = await adapter.deleteRule(ctx, deployment.ruleUid);
        await this.log(
          tenantId,
          deployment,
          'info',
          'deployment.applied',
          deleted.deleted ? 'Rule deleted on target' : 'Rule was not present on target',
          {},
        );
      }
      let observed: ExecutionReport['observed'] = null;
      if (
        adapter.descriptor.capabilities.includes(Capability.RULE_STATUS_READ) &&
        adapter.getRuleStatus
      ) {
        const status = await adapter.getRuleStatus(
          ctx,
          deployment.ruleUid,
          operation === 'deploy' ? snapshot : null,
        );
        observed = { exists: status.exists, contentMatches: status.contentMatches };
        externalId = externalId ?? status.externalId;
      }
      return this.finalize(tenantId, deploymentId, correlationId, {
        succeeded: true,
        errorCode: null,
        externalId,
        observed,
        via: 'direct',
      });
    } catch (error) {
      const failure = classifyFailure(error);
      if (!failure) throw error;
      if (failure.retryable && !lastAttempt) {
        await this.log(
          tenantId,
          deployment,
          'warn',
          'deployment.retry',
          'Target temporarily unavailable; retrying',
          { errorCode: failure.code },
        );
        throw new RetryableDeploymentError(failure.code);
      }
      return fail(failure.code);
    }
  }

  /** Finalizes a CONNECTOR deployment from the agent's reported job result. */
  async finalizeFromConnector(
    tenantId: string,
    deploymentId: string,
    connectorJobId: string,
    correlationId: string,
  ): Promise<string> {
    const job = await withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.connectorJob.findFirst({ where: { tenantId, id: connectorJobId, deploymentId } }),
    );
    if (!job) return 'skipped:job_not_found';
    if (job.status !== ConnectorJobStatus.SUCCEEDED && job.status !== ConnectorJobStatus.FAILED)
      return 'skipped:job_not_final';
    const result = (job.result ?? {}) as {
      externalId?: string | null;
      ruleStatus?: { exists: boolean; contentMatches: boolean | null } | null;
    };
    return this.finalize(tenantId, deploymentId, correlationId, {
      succeeded: job.status === ConnectorJobStatus.SUCCEEDED,
      errorCode: job.errorCode,
      externalId: result.externalId ?? null,
      observed: result.ruleStatus
        ? { exists: result.ruleStatus.exists, contentMatches: result.ruleStatus.contentMatches }
        : null,
      via: 'connector',
    });
  }

  async finalize(
    tenantId: string,
    deploymentId: string,
    correlationId: string,
    report: ExecutionReport,
  ): Promise<string> {
    const outcome = await withDbContext(this.prisma, { tenantId }, async (tx) => {
      await tx.$queryRaw`SELECT id FROM deployments WHERE tenant_id = ${tenantId}::uuid AND id = ${deploymentId}::uuid FOR UPDATE`;
      const deployment = await tx.deployment.findFirst({ where: { tenantId, id: deploymentId } });
      if (
        !deployment ||
        FINAL.includes(deployment.status) ||
        deployment.status === DeploymentStatus.PENDING_APPROVAL
      ) {
        return null;
      }
      const operation = operationOf(deployment);
      let errorCode = report.succeeded ? null : (report.errorCode ?? 'deployment.failed');
      if (report.succeeded && report.observed) {
        const ok =
          operation === 'deploy'
            ? report.observed.exists && report.observed.contentMatches !== false
            : !report.observed.exists;
        if (!ok) errorCode = 'deployment.verification_failed';
      }
      const succeeded = errorCode === null;
      const status = succeeded ? DeploymentStatus.SUCCEEDED : DeploymentStatus.FAILED;
      await tx.deployment.update({
        where: { tenantId_id: { tenantId, id: deploymentId } },
        data: {
          status,
          errorCode,
          externalId: report.externalId?.slice(0, 255) ?? deployment.externalId,
          completedAt: new Date(),
          ...(deployment.startedAt ? {} : { startedAt: new Date() }),
        },
      });
      await log(
        tx,
        deployment,
        succeeded ? 'info' : 'error',
        succeeded ? 'deployment.succeeded' : 'deployment.failed',
        succeeded
          ? report.observed
            ? 'Target state verified'
            : 'Completed (target state not verifiable for this provider)'
          : `Deployment failed (${errorCode})`,
        {
          via: report.via,
          verified: report.observed !== null,
          ...(errorCode ? { errorCode } : {}),
        },
      );
      await tx.rule.updateMany({
        where: { tenantId, id: deployment.ruleId, deletedAt: null },
        data: {
          deploymentStatus: succeeded
            ? operation === 'deploy'
              ? RuleDeploymentStatus.DEPLOYED
              : RuleDeploymentStatus.NOT_DEPLOYED
            : RuleDeploymentStatus.FAILED,
        },
      });
      return { deployment, succeeded, errorCode };
    });
    if (!outcome) return 'skipped:final';
    const { deployment, succeeded, errorCode } = outcome;
    await workerAudit(
      this.prisma,
      tenantId,
      succeeded ? 'deployment.succeeded' : 'deployment.failed',
      'deployment',
      deploymentId,
      {
        integrationId: deployment.integrationId,
        environment: deployment.environment,
        action: deployment.action,
        errorCode,
        via: report.via,
      },
      correlationId,
    );
    await this.webhooks.emit({
      tenantId,
      organizationId: deployment.organizationId,
      type: succeeded ? WebhookEventType.DEPLOYMENT_SUCCEEDED : WebhookEventType.DEPLOYMENT_FAILED,
      correlationId,
      data: {
        deploymentId,
        status: succeeded ? 'SUCCEEDED' : 'FAILED',
        action: deployment.action,
        integrationId: deployment.integrationId,
        environment: deployment.environment,
        ruleId: deployment.ruleId,
        ruleUid: deployment.ruleUid,
        commitSha: deployment.commitSha,
        errorCode,
      },
    });
    return succeeded ? 'succeeded' : `failed:${errorCode}`;
  }

  private async ruleChanged(tenantId: string, deployment: Deployment): Promise<string | null> {
    const rule = await withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.rule.findFirst({
        where: { tenantId, id: deployment.ruleId },
        select: { blobSha: true, deletedAt: true },
      }),
    );
    if (!rule || rule.deletedAt) return 'deployment.rule_removed';
    if (rule.blobSha !== deployment.blobSha) return 'deployment.rule_changed';
    return null;
  }

  private log(
    tenantId: string,
    deployment: Deployment,
    level: 'info' | 'warn' | 'error',
    event: string,
    message: string,
    data: Prisma.InputJsonObject,
  ) {
    return withDbContext(this.prisma, { tenantId }, (tx) =>
      log(tx, deployment, level, event, message, data),
    );
  }
}

async function log(
  tx: DbTransaction,
  deployment: Pick<Deployment, 'tenantId' | 'id'>,
  level: 'info' | 'warn' | 'error',
  event: string,
  message: string,
  data: Prisma.InputJsonObject,
) {
  await tx.deploymentLog.create({
    data: {
      tenantId: deployment.tenantId,
      deploymentId: deployment.id,
      level,
      event,
      message: message.slice(0, 1000),
      data,
    },
  });
}
