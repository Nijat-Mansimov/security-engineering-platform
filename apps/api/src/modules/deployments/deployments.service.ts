import { createHash } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApprovalDecision,
  ConnectorJobType,
  ConnectorStatus,
  DeploymentAction,
  DeploymentStatus,
  IntegrationEnvironment,
  IntegrationExecutionMode,
  IntegrationStatus,
  Prisma,
  RuleValidationStatus,
  isUniqueViolation,
  type DbTransaction,
  type Deployment,
  type DeploymentApproval,
  type DeploymentLog,
  type DeploymentPolicy,
  type Integration,
} from '@sep/database';
import { Capability, type ProviderRegistry } from '@sep/integration-sdk';
import {
  EntitlementKey,
  DeploymentJobName,
  ErrorCode,
  Permission,
  QueueName,
  WebhookEventType,
  converterDialectFor,
  createJobEnvelope,
} from '@sep/shared-types';
import type { Queue } from 'bullmq';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import {
  afterCursor,
  decodeCursor,
  toPage,
  type Page,
  type PaginationQueryDto,
} from '../../common/pagination/pagination';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { PROVIDER_REGISTRY } from '../../infrastructure/integrations/integrations-infra.module';
import { AuditAction, AuditService } from '../audit/audit.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { WebhookEventsService } from '../webhooks/webhook-events.service';
import type {
  CreateDeploymentDto,
  DecisionDto,
  DeploymentListQueryDto,
  UpsertDeploymentPolicyDto,
} from './dto';

type DeploymentRow = Deployment & { approvals: DeploymentApproval[] };

/** A rollback with an empty snapshot query means "remove the rule from the target". */
export function deploymentOperation(
  d: Pick<Deployment, 'action' | 'queryText'>,
): 'deploy' | 'delete' {
  if (d.action === DeploymentAction.UNDEPLOY) return 'delete';
  if (d.action === DeploymentAction.ROLLBACK && d.queryText.length === 0) return 'delete';
  return 'deploy';
}

export function requiredCapability(operation: 'deploy' | 'delete'): Capability {
  return operation === 'deploy' ? Capability.RULE_DEPLOY : Capability.RULE_DELETE;
}

/**
 * Deployment and approval workflow (ADR-0015, master prompt §10). The
 * database enforces the same approval rules with triggers (defence in depth).
 */
@Injectable()
export class DeploymentsService {
  private readonly logger = new Logger(DeploymentsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly authorization: AuthorizationService,
    private readonly webhooks: WebhookEventsService,
    @Inject(PROVIDER_REGISTRY) private readonly registry: ProviderRegistry,
    @InjectQueue(QueueName.DEPLOYMENT) private readonly queue: Queue,
    private readonly entitlements: EntitlementService,
  ) {}

  // ------------------------------------------------------------------ policy

  getPolicy(authz: AuthorizationContext, userId: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const policy = await this.findPolicy(tx, authz);
      if (!policy)
        throw new NotFoundException({
          code: ErrorCode.NOT_FOUND,
          message: 'No deployment policy configured',
        });
      return policyView(policy);
    });
  }

  upsertPolicy(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: UpsertDeploymentPolicyDto,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const existing = await this.findPolicy(tx, authz);
      if (dto.productionApprovals > 1 || dto.nonProductionApprovals > 1) {
        await this.entitlements.assertFeatureInTx(
          tx,
          authz.tenantId,
          EntitlementKey.DEPLOYMENTS_ADVANCED,
        );
      }
      const data = {
        productionApprovals: dto.productionApprovals,
        nonProductionApprovals: dto.nonProductionApprovals,
        allowSelfApprovalNonProduction: dto.allowSelfApprovalNonProduction ?? false,
        allowWarningRules: dto.allowWarningRules ?? false,
        deploymentsEnabled: dto.deploymentsEnabled ?? true,
        updatedByUserId: actor.userId,
      };
      let policy: DeploymentPolicy;
      if (existing) {
        if (dto.version !== existing.version) {
          throw new ConflictException({
            code: ErrorCode.CONFLICT,
            message: 'The policy was changed; reload and retry',
          });
        }
        policy = await tx.deploymentPolicy.update({
          where: { tenantId_id: { tenantId: authz.tenantId, id: existing.id } },
          data: { ...data, version: { increment: 1 } },
        });
      } else {
        policy = await tx.deploymentPolicy.create({
          data: { ...data, tenantId: authz.tenantId, organizationId: org(authz) },
        });
      }
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.DEPLOYMENT_POLICY_UPDATED,
          targetType: 'deployment_policy',
          targetId: policy.id,
          metadata: {
            productionApprovals: data.productionApprovals,
            nonProductionApprovals: data.nonProductionApprovals,
            allowSelfApprovalNonProduction: data.allowSelfApprovalNonProduction,
            allowWarningRules: data.allowWarningRules,
            deploymentsEnabled: data.deploymentsEnabled,
          },
        },
        meta,
      );
      return policyView(policy);
    });
  }

  // ------------------------------------------------------------------ requests

  async create(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateDeploymentDto,
    idempotencyKey: string | undefined,
    meta: RequestMeta,
  ): Promise<{ deployment: ReturnType<typeof deploymentView>; replayed: boolean }> {
    const action = dto.action ?? 'DEPLOY';
    const outcome = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.authorization.assertInTx(
        tx,
        actor.userId,
        { tenantId: authz.tenantId, repositoryId: dto.repositoryId },
        Permission.RULE_DEPLOY,
      );
      const requestHash = sha256(
        JSON.stringify([org(authz), dto.integrationId, dto.repositoryId, dto.ruleId, action]),
      );
      if (idempotencyKey) {
        const existing = await tx.deployment.findUnique({
          where: {
            tenantId_requestedByUserId_idempotencyKey: {
              tenantId: authz.tenantId,
              requestedByUserId: actor.userId,
              idempotencyKey,
            },
          },
          include: { approvals: true },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new ConflictException({
              code: ErrorCode.IDEMPOTENCY_KEY_REUSED,
              message: 'This idempotency key was already used for a different request',
            });
          }
          return { deployment: existing, replayed: true };
        }
      }

      const integration = await this.usableIntegration(tx, authz, dto.integrationId);
      const policy = await this.requirePolicy(tx, authz);
      const operation = action === 'DEPLOY' ? 'deploy' : 'delete';
      this.assertCapability(integration, operation);

      const rule = await tx.rule.findFirst({
        where: {
          tenantId: authz.tenantId,
          repositoryId: dto.repositoryId,
          id: dto.ruleId,
          deletedAt: null,
        },
      });
      if (!rule) throw new NotFoundException('Rule not found');
      if (!rule.currentCommitSha)
        throw notDeployable('The rule has not been indexed from a commit yet');
      const dialect = converterDialectFor(rule.queryLanguage, rule.dialect) ?? rule.dialect ?? '';
      if (operation === 'deploy') {
        const allowed =
          rule.validationStatus === RuleValidationStatus.VALID ||
          (rule.validationStatus === RuleValidationStatus.WARNING && policy.allowWarningRules);
        if (!allowed)
          throw notDeployable(
            `Rule validation status ${rule.validationStatus} is not deployable under the policy`,
          );
        const accepted = this.registry.get(integration.provider)?.descriptor.dialects ?? [];
        if (!accepted.includes(dialect)) {
          throw notDeployable(
            `The target accepts ${accepted.join(', ')} rules; convert the rule (Phase 4), commit it and deploy the committed rule`,
          );
        }
      }
      const gate = approvalGate(integration.environment, policy);
      let deployment: DeploymentRow;
      try {
        deployment = await tx.deployment.create({
          data: {
            tenantId: authz.tenantId,
            organizationId: org(authz),
            integrationId: integration.id,
            action: action === 'DEPLOY' ? DeploymentAction.DEPLOY : DeploymentAction.UNDEPLOY,
            status:
              gate.requiredApprovals === 0
                ? DeploymentStatus.QUEUED
                : DeploymentStatus.PENDING_APPROVAL,
            environment: integration.environment,
            executionMode: integration.executionMode,
            repositoryId: rule.repositoryId,
            ruleId: rule.id,
            ruleUid: rule.ruleUid,
            ruleName: rule.name,
            ruleSeverity: rule.severity,
            ruleDescription: rule.description,
            commitSha: rule.currentCommitSha,
            blobSha: rule.blobSha,
            dialect: /^[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63}/.test(dialect)
              ? dialect
              : 'unknown:unknown',
            queryText: rule.queryText,
            requiredApprovals: gate.requiredApprovals,
            allowSelfApproval: gate.allowSelfApproval,
            requestedByUserId: actor.userId,
            idempotencyKey: idempotencyKey ?? null,
            requestHash,
            ...(gate.requiredApprovals === 0 ? { approvedAt: new Date() } : {}),
          },
          include: { approvals: true },
        });
      } catch (error) {
        if (idempotencyKey && isUniqueViolation(error)) {
          throw new ConflictException({
            code: ErrorCode.CONFLICT,
            message: 'A request with this idempotency key is in progress; retry',
          });
        }
        throw error;
      }
      await log(tx, deployment, 'info', 'deployment.requested', 'Deployment requested', {
        requiredApprovals: gate.requiredApprovals,
        environment: deployment.environment,
      });
      await this.audit.record(
        tx,
        auditEvent(deployment, actor.userId, AuditAction.DEPLOYMENT_REQUESTED),
        meta,
      );
      if (deployment.status === DeploymentStatus.QUEUED)
        await this.prepareExecution(tx, deployment, integration);
      return { deployment, replayed: false };
    });

    if (!outcome.replayed) {
      await this.announce(outcome.deployment, WebhookEventType.DEPLOYMENT_REQUESTED, meta);
      if (outcome.deployment.status === DeploymentStatus.QUEUED)
        await this.enqueueDirect(outcome.deployment, meta, actor.userId);
    }
    return { deployment: deploymentView(outcome.deployment), replayed: outcome.replayed };
  }

  async rollback(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ) {
    const deployment = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.entitlements.assertFeatureInTx(
        tx,
        authz.tenantId,
        EntitlementKey.DEPLOYMENTS_ADVANCED,
      );
      const source = await this.find(tx, authz, id);
      await this.authorization.assertInTx(
        tx,
        actor.userId,
        { tenantId: authz.tenantId, repositoryId: source.repositoryId },
        Permission.RULE_DEPLOY,
      );
      if (
        source.status !== DeploymentStatus.SUCCEEDED ||
        deploymentOperation(source) !== 'deploy'
      ) {
        throw notDeployable('Only a succeeded deployment that deployed a rule can be rolled back');
      }
      const newer = await tx.deployment.findFirst({
        where: {
          tenantId: authz.tenantId,
          integrationId: source.integrationId,
          ruleUid: source.ruleUid,
          repositoryId: source.repositoryId,
          status: DeploymentStatus.SUCCEEDED,
          completedAt: { gt: source.completedAt ?? new Date(0) },
        },
        select: { id: true },
      });
      if (newer)
        throw notDeployable(
          'A newer deployment of this rule exists on the target; roll that one back instead',
        );
      const previous = await tx.deployment.findFirst({
        where: {
          tenantId: authz.tenantId,
          integrationId: source.integrationId,
          ruleUid: source.ruleUid,
          repositoryId: source.repositoryId,
          status: DeploymentStatus.SUCCEEDED,
          completedAt: { lt: source.completedAt ?? new Date(0) },
        },
        orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
      });
      const restore = previous && deploymentOperation(previous) === 'deploy' ? previous : null;
      const integration = await this.usableIntegration(tx, authz, source.integrationId);
      const policy = await this.requirePolicy(tx, authz);
      const operation = restore ? 'deploy' : 'delete';
      this.assertCapability(integration, operation);
      const gate = approvalGate(integration.environment, policy);
      const snapshot = restore ?? source;
      const created = await tx.deployment.create({
        data: {
          tenantId: authz.tenantId,
          organizationId: org(authz),
          integrationId: integration.id,
          action: DeploymentAction.ROLLBACK,
          rollbackOfId: source.id,
          status:
            gate.requiredApprovals === 0
              ? DeploymentStatus.QUEUED
              : DeploymentStatus.PENDING_APPROVAL,
          environment: integration.environment,
          executionMode: integration.executionMode,
          repositoryId: snapshot.repositoryId,
          ruleId: snapshot.ruleId,
          ruleUid: snapshot.ruleUid,
          ruleName: snapshot.ruleName,
          ruleSeverity: snapshot.ruleSeverity,
          ruleDescription: snapshot.ruleDescription,
          commitSha: snapshot.commitSha,
          blobSha: snapshot.blobSha,
          dialect: snapshot.dialect,
          queryText: restore ? restore.queryText : '',
          requiredApprovals: gate.requiredApprovals,
          allowSelfApproval: gate.allowSelfApproval,
          requestedByUserId: actor.userId,
          requestHash: sha256(
            JSON.stringify(['rollback', source.id, restore?.id ?? null, Date.now()]),
          ),
          ...(gate.requiredApprovals === 0 ? { approvedAt: new Date() } : {}),
        },
        include: { approvals: true },
      });
      await log(tx, created, 'info', 'deployment.requested', 'Rollback requested', {
        rollbackOf: source.id,
        restores: restore?.id ?? null,
        operation,
      });
      await this.audit.record(
        tx,
        auditEvent(created, actor.userId, AuditAction.DEPLOYMENT_REQUESTED),
        meta,
      );
      if (created.status === DeploymentStatus.QUEUED)
        await this.prepareExecution(tx, created, integration);
      return created;
    });
    await this.announce(deployment, WebhookEventType.DEPLOYMENT_REQUESTED, meta);
    if (deployment.status === DeploymentStatus.QUEUED)
      await this.enqueueDirect(deployment, meta, actor.userId);
    return deploymentView(deployment);
  }

  // ------------------------------------------------------------------ decisions

  async approve(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    dto: DecisionDto,
    meta: RequestMeta,
  ) {
    const result = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const deployment = await this.lockPending(tx, authz, id);
      if (!deployment.allowSelfApproval && deployment.requestedByUserId === actor.userId) {
        throw new ForbiddenException({
          code: ErrorCode.APPROVAL_NOT_ALLOWED,
          message: 'The requester cannot approve their own deployment',
        });
      }
      await this.insertDecision(
        tx,
        deployment,
        actor.userId,
        ApprovalDecision.APPROVED,
        dto.comment,
      );
      const approvals = await tx.deploymentApproval.findMany({
        where: { tenantId: authz.tenantId, deploymentId: id, decision: ApprovalDecision.APPROVED },
      });
      const counted = approvals.filter(
        (a) => deployment.allowSelfApproval || a.approverUserId !== deployment.requestedByUserId,
      ).length;
      await log(tx, deployment, 'info', 'deployment.approved', 'Approval recorded', {
        approvals: counted,
        required: deployment.requiredApprovals,
      });
      await this.audit.record(
        tx,
        auditEvent(deployment, actor.userId, AuditAction.DEPLOYMENT_APPROVED),
        meta,
      );
      let queued = false;
      if (counted >= deployment.requiredApprovals) {
        const integration = await this.usableIntegration(tx, authz, deployment.integrationId);
        this.assertCapability(integration, deploymentOperation(deployment));
        await tx.deployment.update({
          where: { tenantId_id: { tenantId: authz.tenantId, id } },
          data: { status: DeploymentStatus.QUEUED, approvedAt: new Date() },
        });
        await log(
          tx,
          deployment,
          'info',
          'deployment.queued',
          'Approvals complete; deployment queued',
          {},
        );
        await this.audit.record(
          tx,
          auditEvent(deployment, actor.userId, AuditAction.DEPLOYMENT_QUEUED),
          meta,
        );
        await this.prepareExecution(tx, deployment, integration);
        queued = true;
      }
      return { queued, row: await this.find(tx, authz, id) };
    });
    await this.announce(result.row, WebhookEventType.DEPLOYMENT_APPROVED, meta);
    if (result.queued) await this.enqueueDirect(result.row, meta, actor.userId);
    return deploymentView(result.row);
  }

  async reject(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    dto: DecisionDto,
    meta: RequestMeta,
  ) {
    const row = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const deployment = await this.lockPending(tx, authz, id);
      if (!deployment.allowSelfApproval && deployment.requestedByUserId === actor.userId) {
        throw new ForbiddenException({
          code: ErrorCode.APPROVAL_NOT_ALLOWED,
          message: 'The requester cannot decide on their own deployment; cancel it instead',
        });
      }
      await this.insertDecision(
        tx,
        deployment,
        actor.userId,
        ApprovalDecision.REJECTED,
        dto.comment,
      );
      await tx.deployment.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id } },
        data: { status: DeploymentStatus.REJECTED, completedAt: new Date() },
      });
      await log(tx, deployment, 'warn', 'deployment.rejected', 'Deployment rejected', {});
      await this.audit.record(
        tx,
        auditEvent(deployment, actor.userId, AuditAction.DEPLOYMENT_REJECTED),
        meta,
      );
      return this.find(tx, authz, id);
    });
    await this.announce(row, WebhookEventType.DEPLOYMENT_REJECTED, meta);
    return deploymentView(row);
  }

  async cancel(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const deployment = await this.lockPending(tx, authz, id);
      if (deployment.requestedByUserId !== actor.userId) {
        await this.authorization.assertInTx(
          tx,
          actor.userId,
          { tenantId: authz.tenantId, organizationId: org(authz) },
          Permission.DEPLOYMENT_APPROVE,
        );
      }
      await tx.deployment.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id } },
        data: { status: DeploymentStatus.CANCELLED, completedAt: new Date() },
      });
      await log(tx, deployment, 'info', 'deployment.cancelled', 'Deployment cancelled', {});
      await this.audit.record(
        tx,
        auditEvent(deployment, actor.userId, AuditAction.DEPLOYMENT_CANCELLED),
        meta,
      );
      return deploymentView(await this.find(tx, authz, id));
    });
  }

  // ------------------------------------------------------------------ reads

  list(
    authz: AuthorizationContext,
    userId: string,
    q: DeploymentListQueryDto,
  ): Promise<Page<ReturnType<typeof deploymentView>>> {
    const cursor = decodeCursor(q.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.deployment.findMany({
        where: {
          tenantId: authz.tenantId,
          organizationId: org(authz),
          ...(q.status ? { status: q.status as DeploymentStatus } : {}),
          ...(q.integrationId ? { integrationId: q.integrationId } : {}),
          ...afterCursor(cursor, 'id', 'desc'),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
        include: { approvals: true },
      });
      return toPage(rows, q.limit, (r) => r, deploymentView);
    });
  }

  get(authz: AuthorizationContext, userId: string, id: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) =>
      deploymentView(await this.find(tx, authz, id)),
    );
  }

  logs(authz: AuthorizationContext, userId: string, id: string, q: PaginationQueryDto) {
    const cursor = decodeCursor(q.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      await this.find(tx, authz, id);
      const rows = await tx.deploymentLog.findMany({
        where: { tenantId: authz.tenantId, deploymentId: id, ...afterCursor(cursor, 'id') },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: q.limit + 1,
      });
      return toPage(rows, q.limit, (r) => r, logView);
    });
  }

  // ------------------------------------------------------------------ internals

  private async lockPending(
    tx: DbTransaction,
    authz: AuthorizationContext,
    id: string,
  ): Promise<DeploymentRow> {
    // Serialises concurrent decisions on the same deployment.
    await tx.$queryRaw`SELECT id FROM deployments WHERE tenant_id = ${authz.tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    const deployment = await this.find(tx, authz, id);
    if (deployment.status !== DeploymentStatus.PENDING_APPROVAL) {
      throw new ConflictException({
        code: ErrorCode.CONFLICT,
        message: `Deployment is ${deployment.status}, not awaiting approval`,
      });
    }
    return deployment;
  }

  private async insertDecision(
    tx: DbTransaction,
    deployment: Deployment,
    userId: string,
    decision: ApprovalDecision,
    comment: string | undefined,
  ) {
    try {
      await tx.deploymentApproval.create({
        data: {
          tenantId: deployment.tenantId,
          deploymentId: deployment.id,
          approverUserId: userId,
          decision,
          comment: comment ?? null,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'You have already decided on this deployment',
        });
      }
      throw error;
    }
  }

  /** Inside the transaction that queues the deployment: connector jobs are created atomically. */
  private async prepareExecution(
    tx: DbTransaction,
    deployment: Deployment,
    integration: Integration,
  ) {
    if (
      integration.executionMode !== IntegrationExecutionMode.CONNECTOR ||
      !integration.connectorId
    )
      return;
    const operation = deploymentOperation(deployment);
    await tx.connectorJob.create({
      data: {
        tenantId: deployment.tenantId,
        connectorId: integration.connectorId,
        integrationId: integration.id,
        deploymentId: deployment.id,
        type: operation === 'deploy' ? ConnectorJobType.RULE_DEPLOY : ConnectorJobType.RULE_DELETE,
        payload: {
          deploymentId: deployment.id,
          integration: {
            id: integration.id,
            provider: integration.provider,
            config: integration.config,
          },
          rule: {
            uid: deployment.ruleUid,
            name: deployment.ruleName,
            description: deployment.ruleDescription,
            severity: deployment.ruleSeverity,
            dialect: deployment.dialect,
            query: deployment.queryText,
            commitSha: deployment.commitSha,
          },
        } as Prisma.InputJsonObject,
      },
    });
    await log(tx, deployment, 'info', 'deployment.dispatched', 'Job created for connector', {
      connectorId: integration.connectorId,
    });
  }

  private async enqueueDirect(deployment: Deployment, meta: RequestMeta, userId: string) {
    if (deployment.executionMode !== IntegrationExecutionMode.DIRECT) return;
    try {
      await this.queue.add(
        DeploymentJobName.EXECUTE,
        createJobEnvelope({
          correlationId: meta.requestId,
          tenantId: deployment.tenantId,
          payload: { deploymentId: deployment.id },
        }),
        { jobId: deployment.id },
      );
    } catch (error) {
      this.logger.error(
        { err: error instanceof Error ? error.message : 'unknown' },
        'deployment enqueue failed',
      );
      await this.db.tenant(deployment.tenantId, userId, async (tx) => {
        const updated = await tx.deployment.updateMany({
          where: {
            tenantId: deployment.tenantId,
            id: deployment.id,
            status: DeploymentStatus.QUEUED,
          },
          data: {
            status: DeploymentStatus.FAILED,
            errorCode: 'queue.unavailable',
            completedAt: new Date(),
          },
        });
        if (updated.count > 0)
          await log(tx, deployment, 'error', 'deployment.failed', 'Queue unavailable', {});
      });
      throw new ServiceUnavailableException({
        code: ErrorCode.QUEUE_UNAVAILABLE,
        message: 'The deployment could not be queued; request it again later',
      });
    }
  }

  private async announce(deployment: Deployment, type: WebhookEventType, meta: RequestMeta) {
    await this.webhooks.emit({
      tenantId: deployment.tenantId,
      organizationId: deployment.organizationId,
      type,
      correlationId: meta.requestId,
      data: {
        deploymentId: deployment.id,
        status: deployment.status,
        action: deployment.action,
        integrationId: deployment.integrationId,
        environment: deployment.environment,
        ruleId: deployment.ruleId,
        ruleUid: deployment.ruleUid,
        commitSha: deployment.commitSha,
      },
    });
  }

  private async usableIntegration(
    tx: DbTransaction,
    authz: AuthorizationContext,
    id: string,
  ): Promise<Integration> {
    const integration = await tx.integration.findFirst({
      where: { tenantId: authz.tenantId, organizationId: org(authz), id },
      include: { credential: { select: { id: true } }, connector: { select: { status: true } } },
    });
    if (!integration) throw new NotFoundException('Integration not found');
    if (integration.status !== IntegrationStatus.ACTIVE)
      throw notDeployable('The integration is disabled');
    if (integration.executionMode === IntegrationExecutionMode.DIRECT && !integration.credential) {
      throw notDeployable('The integration has no credential');
    }
    if (
      integration.executionMode === IntegrationExecutionMode.CONNECTOR &&
      integration.connector?.status !== ConnectorStatus.ACTIVE
    ) {
      throw notDeployable('The integration connector is disabled');
    }
    return integration;
  }

  private assertCapability(integration: Integration, operation: 'deploy' | 'delete') {
    const capability = requiredCapability(operation);
    if (!this.registry.has(integration.provider, capability)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.CAPABILITY_NOT_SUPPORTED,
        message: `Provider ${integration.provider} does not support ${capability}`,
      });
    }
  }

  private findPolicy(tx: DbTransaction, authz: AuthorizationContext) {
    return tx.deploymentPolicy.findUnique({
      where: { tenantId_organizationId: { tenantId: authz.tenantId, organizationId: org(authz) } },
    });
  }

  private async requirePolicy(
    tx: DbTransaction,
    authz: AuthorizationContext,
  ): Promise<DeploymentPolicy> {
    const policy = await this.findPolicy(tx, authz);
    if (!policy || !policy.deploymentsEnabled) {
      throw new UnprocessableEntityException({
        code: ErrorCode.DEPLOYMENT_POLICY_REQUIRED,
        message: policy
          ? 'Deployments are disabled by the organization policy'
          : 'Configure a deployment policy first',
      });
    }
    return policy;
  }

  private async find(
    tx: DbTransaction,
    authz: AuthorizationContext,
    id: string,
  ): Promise<DeploymentRow> {
    const row = await tx.deployment.findFirst({
      where: { tenantId: authz.tenantId, organizationId: org(authz), id },
      include: { approvals: { orderBy: { createdAt: 'asc' } } },
    });
    if (!row) throw new NotFoundException();
    return row;
  }
}

export function approvalGate(environment: IntegrationEnvironment, policy: DeploymentPolicy) {
  if (environment === IntegrationEnvironment.PRODUCTION) {
    return { requiredApprovals: Math.max(1, policy.productionApprovals), allowSelfApproval: false };
  }
  return {
    requiredApprovals: policy.nonProductionApprovals,
    allowSelfApproval: policy.allowSelfApprovalNonProduction,
  };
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
      message,
      data,
    },
  });
}

function auditEvent(d: Deployment, actorUserId: string, action: AuditAction) {
  return {
    tenantId: d.tenantId,
    actorUserId,
    action,
    targetType: 'deployment',
    targetId: d.id,
    metadata: {
      integrationId: d.integrationId,
      environment: d.environment,
      action: d.action,
      ruleId: d.ruleId,
      commitSha: d.commitSha,
    },
  };
}

function notDeployable(message: string) {
  return new UnprocessableEntityException({ code: ErrorCode.RULE_NOT_DEPLOYABLE, message });
}

function org(authz: AuthorizationContext): string {
  return authz.organizationId ?? '';
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function policyView(p: DeploymentPolicy) {
  return {
    id: p.id,
    organizationId: p.organizationId,
    productionApprovals: p.productionApprovals,
    nonProductionApprovals: p.nonProductionApprovals,
    allowSelfApprovalNonProduction: p.allowSelfApprovalNonProduction,
    allowWarningRules: p.allowWarningRules,
    deploymentsEnabled: p.deploymentsEnabled,
    version: p.version,
    updatedByUserId: p.updatedByUserId,
    updatedAt: p.updatedAt.toISOString(),
  };
}

export function deploymentView(d: DeploymentRow) {
  return {
    id: d.id,
    organizationId: d.organizationId,
    integrationId: d.integrationId,
    action: d.action,
    operation: deploymentOperation(d),
    status: d.status,
    environment: d.environment,
    executionMode: d.executionMode,
    rule: {
      repositoryId: d.repositoryId,
      ruleId: d.ruleId,
      uid: d.ruleUid,
      name: d.ruleName,
      severity: d.ruleSeverity,
      commitSha: d.commitSha,
      blobSha: d.blobSha,
      dialect: d.dialect,
      query: d.queryText,
    },
    rollbackOfId: d.rollbackOfId,
    requiredApprovals: d.requiredApprovals,
    allowSelfApproval: d.allowSelfApproval,
    approvals: d.approvals.map((a) => ({
      approverUserId: a.approverUserId,
      decision: a.decision,
      comment: a.comment,
      createdAt: a.createdAt.toISOString(),
    })),
    requestedByUserId: d.requestedByUserId,
    externalId: d.externalId,
    errorCode: d.errorCode,
    attempts: d.attempts,
    createdAt: d.createdAt.toISOString(),
    approvedAt: d.approvedAt?.toISOString() ?? null,
    startedAt: d.startedAt?.toISOString() ?? null,
    completedAt: d.completedAt?.toISOString() ?? null,
  };
}

function logView(l: DeploymentLog) {
  return {
    id: l.id,
    level: l.level,
    event: l.event,
    message: l.message,
    data: l.data,
    createdAt: l.createdAt.toISOString(),
  };
}
