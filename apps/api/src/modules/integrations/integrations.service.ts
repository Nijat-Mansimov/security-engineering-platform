import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { EnvelopeCipher } from '@sep/crypto';
import {
  ConnectorJobType,
  ConnectorStatus,
  IntegrationExecutionMode,
  Prisma,
  type DbTransaction,
  type Integration,
  type IntegrationCredential,
  type IntegrationEvent,
} from '@sep/database';
import { describeProvider } from '@sep/integrations';
import type { ProviderRegistry, SafeHttpClient } from '@sep/integration-sdk';
import {
  EntitlementKey,
  ConnectorMaintenanceJobName,
  ErrorCode,
  QueueName,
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
import {
  CREDENTIAL_CIPHER,
  OUTBOUND_HTTP,
  PROVIDER_REGISTRY,
  assertDestinationAllowed,
  credentialAad,
} from '../../infrastructure/integrations/integrations-infra.module';
import { AuditAction, AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import type { CreateIntegrationDto, SetCredentialDto, UpdateIntegrationDto } from './dto';

type IntegrationRow = Integration & { credential: IntegrationCredential | null };

export interface IntegrationView {
  id: string;
  organizationId: string;
  name: string;
  provider: string;
  environment: string;
  executionMode: string;
  connectorId: string | null;
  config: unknown;
  status: string;
  health: string;
  healthCheckedAt: string | null;
  capabilities: string[];
  credential: { kind: string; rotatedAt: string } | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** SIEM/XDR integrations and their write-only credentials (ADR-0015). */
@Injectable()
export class IntegrationsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    @Inject(PROVIDER_REGISTRY) private readonly registry: ProviderRegistry,
    @Inject(CREDENTIAL_CIPHER) private readonly cipher: EnvelopeCipher,
    @Inject(OUTBOUND_HTTP) private readonly http: SafeHttpClient,
    @InjectQueue(QueueName.CONNECTOR) private readonly queue: Queue,
    private readonly entitlements: EntitlementService,
  ) {}

  providers() {
    return { items: this.registry.list().map((a) => describeProvider(a.descriptor)) };
  }

  list(
    authz: AuthorizationContext,
    userId: string,
    q: PaginationQueryDto,
  ): Promise<Page<IntegrationView>> {
    const cursor = decodeCursor(q.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.integration.findMany({
        where: {
          tenantId: authz.tenantId,
          organizationId: org(authz),
          ...afterCursor(cursor, 'id'),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: q.limit + 1,
        include: { credential: true },
      });
      return toPage(
        rows,
        q.limit,
        (r) => r,
        (r) => this.view(r),
      );
    });
  }

  get(authz: AuthorizationContext, userId: string, id: string): Promise<IntegrationView> {
    return this.db.tenant(authz.tenantId, userId, async (tx) =>
      this.view(await this.find(tx, authz, id)),
    );
  }

  async create(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateIntegrationDto,
    meta: RequestMeta,
  ): Promise<IntegrationView> {
    const adapter = this.registry.get(dto.provider);
    if (!adapter) {
      throw new UnprocessableEntityException({
        code: ErrorCode.UNPROCESSABLE,
        message: 'Unknown provider',
      });
    }
    if (!adapter.descriptor.executionModes.includes(dto.executionMode)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.UNPROCESSABLE,
        message: `Provider does not support ${dto.executionMode} execution`,
      });
    }
    if ((dto.executionMode === 'CONNECTOR') !== Boolean(dto.connectorId)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.VALIDATION_FAILED,
        message: '"connectorId" is required for CONNECTOR execution and not allowed otherwise',
      });
    }
    const config = this.parseConfig(dto.provider, dto.config);
    if (dto.executionMode === 'DIRECT') await this.assertDirectUrl(config);

    try {
      return await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
        await this.entitlements.assertWithinLimitInTx(
          tx,
          authz.tenantId,
          EntitlementKey.INTEGRATIONS_MAX,
          await tx.integration.count({ where: { tenantId: authz.tenantId } }),
        );
        if (dto.connectorId) await this.assertConnector(tx, authz, dto.connectorId);
        const row = await tx.integration.create({
          data: {
            tenantId: authz.tenantId,
            organizationId: org(authz),
            name: dto.name,
            provider: dto.provider,
            environment: dto.environment,
            executionMode: dto.executionMode,
            connectorId: dto.connectorId ?? null,
            config: config as Prisma.InputJsonObject,
            createdByUserId: actor.userId,
          },
          include: { credential: true },
        });
        await this.audit.record(
          tx,
          {
            tenantId: authz.tenantId,
            actorUserId: actor.userId,
            action: AuditAction.INTEGRATION_CREATED,
            targetType: 'integration',
            targetId: row.id,
            metadata: {
              provider: row.provider,
              environment: row.environment,
              executionMode: row.executionMode,
            },
          },
          meta,
        );
        return this.view(row);
      });
    } catch (error) {
      throw nameConflict(error);
    }
  }

  async update(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    dto: UpdateIntegrationDto,
    meta: RequestMeta,
  ): Promise<IntegrationView> {
    const current = await this.db.tenant(authz.tenantId, actor.userId, (tx) =>
      this.find(tx, authz, id),
    );
    const config = dto.config ? this.parseConfig(current.provider, dto.config) : null;
    if (config && current.executionMode === IntegrationExecutionMode.DIRECT)
      await this.assertDirectUrl(config);
    try {
      return await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
        const result = await tx.integration.updateMany({
          where: { tenantId: authz.tenantId, id, version: dto.version },
          data: {
            ...(dto.name ? { name: dto.name } : {}),
            ...(config
              ? {
                  config: config as Prisma.InputJsonObject,
                  health: 'UNKNOWN',
                  healthCheckedAt: null,
                }
              : {}),
            ...(dto.status ? { status: dto.status } : {}),
            version: { increment: 1 },
          },
        });
        if (result.count === 0) {
          throw new ConflictException({
            code: ErrorCode.CONFLICT,
            message: 'The integration was changed; reload and retry',
          });
        }
        await this.audit.record(
          tx,
          {
            tenantId: authz.tenantId,
            actorUserId: actor.userId,
            action: AuditAction.INTEGRATION_UPDATED,
            targetType: 'integration',
            targetId: id,
            metadata: { fields: Object.keys(dto).filter((k) => k !== 'version') },
          },
          meta,
        );
        return this.view(await this.find(tx, authz, id));
      });
    } catch (error) {
      throw nameConflict(error);
    }
  }

  async remove(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ) {
    await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      const deployments = await tx.deployment.count({
        where: { tenantId: authz.tenantId, integrationId: id },
      });
      if (deployments > 0) {
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'The integration has deployment history; disable it instead of deleting it',
        });
      }
      await tx.integration.delete({ where: { tenantId_id: { tenantId: authz.tenantId, id } } });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.INTEGRATION_DELETED,
          targetType: 'integration',
          targetId: id,
        },
        meta,
      );
    });
  }

  async setCredential(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    dto: SetCredentialDto,
    meta: RequestMeta,
  ): Promise<IntegrationView> {
    const current = await this.db.tenant(authz.tenantId, actor.userId, (tx) =>
      this.find(tx, authz, id),
    );
    if (current.executionMode !== IntegrationExecutionMode.DIRECT) {
      throw new UnprocessableEntityException({
        code: ErrorCode.OPERATION_NOT_ALLOWED,
        message: 'Connector integrations keep credentials in the customer environment',
      });
    }
    const kinds =
      this.registry.get(current.provider)?.descriptor.credentialKinds.map((k) => k.kind) ?? [];
    if (!kinds.includes(dto.kind)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.VALIDATION_FAILED,
        message: `Credential kind must be one of: ${kinds.join(', ')}`,
      });
    }
    const { envelope, kekId } = await this.cipher.encrypt(
      dto.secret,
      credentialAad(authz.tenantId, id, dto.kind),
    );
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const existing = await tx.integrationCredential.findUnique({
        where: { tenantId_integrationId: { tenantId: authz.tenantId, integrationId: id } },
        select: { id: true },
      });
      const now = new Date();
      await tx.integrationCredential.upsert({
        where: { tenantId_integrationId: { tenantId: authz.tenantId, integrationId: id } },
        create: {
          tenantId: authz.tenantId,
          integrationId: id,
          kind: dto.kind,
          ciphertext: envelope,
          kekId,
          createdByUserId: actor.userId,
        },
        update: {
          kind: dto.kind,
          ciphertext: envelope,
          kekId,
          rotatedAt: now,
          createdByUserId: actor.userId,
        },
      });
      await tx.integration.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id } },
        data: { health: 'UNKNOWN', healthCheckedAt: null },
      });
      await tx.integrationEvent.create({
        data: {
          tenantId: authz.tenantId,
          integrationId: id,
          type: existing ? 'credential.rotated' : 'credential.set',
          actorUserId: actor.userId,
          data: { kind: dto.kind, kekId },
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.INTEGRATION_CREDENTIAL_SET,
          targetType: 'integration',
          targetId: id,
          metadata: { kind: dto.kind, rotated: Boolean(existing) },
        },
        meta,
      );
      return this.view(await this.find(tx, authz, id));
    });
  }

  async deleteCredential(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ) {
    await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      const deleted = await tx.integrationCredential.deleteMany({
        where: { tenantId: authz.tenantId, integrationId: id },
      });
      if (deleted.count === 0) throw new NotFoundException();
      await tx.integrationEvent.create({
        data: {
          tenantId: authz.tenantId,
          integrationId: id,
          type: 'credential.deleted',
          actorUserId: actor.userId,
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.INTEGRATION_CREDENTIAL_DELETED,
          targetType: 'integration',
          targetId: id,
        },
        meta,
      );
    });
  }

  /** Queues a connection test (worker for DIRECT, the agent for CONNECTOR). */
  async healthCheck(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ) {
    const current = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const row = await this.find(tx, authz, id);
      let connectorJobId: string | null = null;
      if (row.executionMode === IntegrationExecutionMode.CONNECTOR && row.connectorId) {
        const job = await tx.connectorJob.create({
          data: {
            tenantId: authz.tenantId,
            connectorId: row.connectorId,
            integrationId: row.id,
            type: ConnectorJobType.INTEGRATION_HEALTH,
            payload: { integration: { id: row.id, provider: row.provider } },
          },
        });
        connectorJobId = job.id;
      }
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.INTEGRATION_HEALTH_CHECK_REQUESTED,
          targetType: 'integration',
          targetId: id,
        },
        meta,
      );
      return { row, connectorJobId };
    });
    if (current.row.executionMode === IntegrationExecutionMode.DIRECT) {
      await this.queue.add(
        ConnectorMaintenanceJobName.INTEGRATION_HEALTH,
        createJobEnvelope({
          correlationId: meta.requestId,
          tenantId: authz.tenantId,
          payload: { integrationId: id },
        }),
        { jobId: `health-${id}-${randomUUID()}` },
      );
    }
    return { integrationId: id, queued: true, connectorJobId: current.connectorJobId };
  }

  events(authz: AuthorizationContext, userId: string, id: string, q: PaginationQueryDto) {
    const cursor = decodeCursor(q.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      await this.find(tx, authz, id);
      const rows = await tx.integrationEvent.findMany({
        where: {
          tenantId: authz.tenantId,
          integrationId: id,
          ...afterCursor(cursor, 'id', 'desc'),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
      });
      return toPage(rows, q.limit, (r) => r, eventView);
    });
  }

  // ---------------------------------------------------------------- internals

  private parseConfig(provider: string, config: Record<string, unknown>): Record<string, unknown> {
    const adapter = this.registry.get(provider);
    if (!adapter)
      throw new UnprocessableEntityException({
        code: ErrorCode.UNPROCESSABLE,
        message: 'Unknown provider',
      });
    const parsed = adapter.descriptor.configSchema.safeParse(config);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        code: ErrorCode.VALIDATION_FAILED,
        message: 'Invalid provider configuration',
        details: parsed.error.issues
          .slice(0, 20)
          .map((i) => ({ field: `config.${i.path.join('.')}`, message: i.message })),
      });
    }
    return parsed.data as Record<string, unknown>;
  }

  private async assertDirectUrl(config: Record<string, unknown>) {
    if (typeof config.baseUrl === 'string')
      await assertDestinationAllowed(this.http, config.baseUrl, 'config.baseUrl');
  }

  private async assertConnector(
    tx: DbTransaction,
    authz: AuthorizationContext,
    connectorId: string,
  ) {
    const connector = await tx.connector.findFirst({
      where: { tenantId: authz.tenantId, organizationId: org(authz), id: connectorId },
      select: { status: true },
    });
    if (!connector) throw new NotFoundException('Connector not found');
    if (connector.status !== ConnectorStatus.ACTIVE) {
      throw new UnprocessableEntityException({
        code: ErrorCode.OPERATION_NOT_ALLOWED,
        message: 'Connector is disabled',
      });
    }
  }

  private async find(
    tx: DbTransaction,
    authz: AuthorizationContext,
    id: string,
  ): Promise<IntegrationRow> {
    const row = await tx.integration.findFirst({
      where: { tenantId: authz.tenantId, organizationId: org(authz), id },
      include: { credential: true },
    });
    if (!row) throw new NotFoundException();
    return row;
  }

  private view(row: IntegrationRow): IntegrationView {
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      provider: row.provider,
      environment: row.environment,
      executionMode: row.executionMode,
      connectorId: row.connectorId,
      config: row.config,
      status: row.status,
      health: row.health,
      healthCheckedAt: row.healthCheckedAt?.toISOString() ?? null,
      capabilities: [...(this.registry.get(row.provider)?.descriptor.capabilities ?? [])],
      // Never the secret or its ciphertext.
      credential: row.credential
        ? { kind: row.credential.kind, rotatedAt: row.credential.rotatedAt.toISOString() }
        : null,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

function org(authz: AuthorizationContext): string {
  return authz.organizationId ?? '';
}

function nameConflict(error: unknown): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return new ConflictException({
      code: ErrorCode.CONFLICT,
      message: 'An integration with this name already exists',
    });
  }
  return error;
}

function eventView(row: IntegrationEvent) {
  return {
    id: row.id,
    type: row.type,
    actorUserId: row.actorUserId,
    data: row.data,
    createdAt: row.createdAt.toISOString(),
  };
}
