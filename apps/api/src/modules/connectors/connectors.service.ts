import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { generateToken } from '@sep/crypto';
import {
  ConnectorInstanceStatus,
  ConnectorStatus,
  Prisma,
  type Connector,
  type ConnectorInstance,
  type ConnectorJob,
  type DbTransaction,
} from '@sep/database';
import { EntitlementKey, ErrorCode } from '@sep/shared-types';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import {
  afterCursor,
  decodeCursor,
  toPage,
  type PaginationQueryDto,
} from '../../common/pagination/pagination';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuditAction, AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import type { CreateConnectorDto, CreateEnrollmentTokenDto, UpdateConnectorDto } from './dto';

export const ENROLLMENT_TOKEN_PREFIX = 'sep_cet_';

/** Connector agents, enrollment and instances (ADR-0016). */
@Injectable()
export class ConnectorsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly entitlements: EntitlementService,
  ) {}

  list(authz: AuthorizationContext, userId: string, q: PaginationQueryDto) {
    const cursor = decodeCursor(q.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.connector.findMany({
        where: {
          tenantId: authz.tenantId,
          organizationId: org(authz),
          ...afterCursor(cursor, 'id'),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: q.limit + 1,
      });
      return toPage(rows, q.limit, (r) => r, connectorView);
    });
  }

  get(authz: AuthorizationContext, userId: string, id: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const connector = await this.find(tx, authz, id);
      const instances = await tx.connectorInstance.findMany({
        where: { tenantId: authz.tenantId, connectorId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 100,
      });
      return { ...connectorView(connector), instances: instances.map(instanceView) };
    });
  }

  async create(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateConnectorDto,
    meta: RequestMeta,
  ) {
    try {
      return await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
        await this.entitlements.assertWithinLimitInTx(
          tx,
          authz.tenantId,
          EntitlementKey.CONNECTORS_MAX,
          await tx.connector.count({ where: { tenantId: authz.tenantId } }),
        );
        const row = await tx.connector.create({
          data: {
            tenantId: authz.tenantId,
            organizationId: org(authz),
            name: dto.name,
            description: dto.description ?? null,
            createdByUserId: actor.userId,
          },
        });
        await this.audit.record(
          tx,
          {
            tenantId: authz.tenantId,
            actorUserId: actor.userId,
            action: AuditAction.CONNECTOR_CREATED,
            targetType: 'connector',
            targetId: row.id,
          },
          meta,
        );
        return connectorView(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'A connector with this name already exists',
        });
      }
      throw error;
    }
  }

  update(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    dto: UpdateConnectorDto,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      const row = await tx.connector.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id } },
        data: {
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.status ? { status: dto.status } : {}),
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.CONNECTOR_UPDATED,
          targetType: 'connector',
          targetId: id,
          metadata: { fields: Object.keys(dto), ...(dto.status ? { status: dto.status } : {}) },
        },
        meta,
      );
      return connectorView(row);
    });
  }

  async remove(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ) {
    await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      const integrations = await tx.integration.count({
        where: { tenantId: authz.tenantId, connectorId: id },
      });
      if (integrations > 0) {
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'Integrations still use this connector',
        });
      }
      await tx.connector.delete({ where: { tenantId_id: { tenantId: authz.tenantId, id } } });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.CONNECTOR_DELETED,
          targetType: 'connector',
          targetId: id,
        },
        meta,
      );
    });
  }

  /** Creates a single-use enrollment token. The token is returned once; only its hash is stored. */
  createEnrollmentToken(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    dto: CreateEnrollmentTokenDto,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const connector = await this.find(tx, authz, id);
      if (connector.status !== ConnectorStatus.ACTIVE) {
        throw new ConflictException({
          code: ErrorCode.OPERATION_NOT_ALLOWED,
          message: 'Connector is disabled',
        });
      }
      const generated = generateToken(ENROLLMENT_TOKEN_PREFIX);
      const ttl = dto.ttlMinutes ?? this.config.CONNECTOR_ENROLLMENT_TTL_MINUTES;
      const expiresAt = new Date(Date.now() + ttl * 60_000);
      const row = await tx.connectorEnrollmentToken.create({
        data: {
          tenantId: authz.tenantId,
          connectorId: id,
          tokenHash: generated.hash,
          displayPrefix: generated.displayPrefix,
          expiresAt,
          createdByUserId: actor.userId,
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.CONNECTOR_ENROLLMENT_TOKEN_CREATED,
          targetType: 'connector',
          targetId: id,
          metadata: { tokenId: row.id, displayPrefix: generated.displayPrefix, ttlMinutes: ttl },
        },
        meta,
      );
      return {
        id: row.id,
        token: generated.token,
        displayPrefix: generated.displayPrefix,
        expiresAt: expiresAt.toISOString(),
        gatewayUrl: this.config.CONNECTOR_GATEWAY_PUBLIC_URL,
      };
    });
  }

  revokeInstance(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    instanceId: string,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      const instance = await tx.connectorInstance.findFirst({
        where: { tenantId: authz.tenantId, connectorId: id, id: instanceId },
      });
      if (!instance) throw new NotFoundException();
      if (instance.status === ConnectorInstanceStatus.REVOKED) return instanceView(instance);
      const updated = await tx.connectorInstance.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id: instanceId } },
        data: {
          status: ConnectorInstanceStatus.REVOKED,
          revokedAt: new Date(),
          revokedByUserId: actor.userId,
        },
      });
      // Jobs leased by the revoked instance go back to the queue.
      await tx.connectorJob.updateMany({
        where: { tenantId: authz.tenantId, leasedByInstanceId: instanceId, status: 'LEASED' },
        data: { status: 'QUEUED', leasedByInstanceId: null, leaseExpiresAt: null },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.CONNECTOR_INSTANCE_REVOKED,
          targetType: 'connector_instance',
          targetId: instanceId,
          metadata: { connectorId: id, certSerial: instance.certSerial },
        },
        meta,
      );
      return instanceView(updated);
    });
  }

  jobs(authz: AuthorizationContext, userId: string, id: string, q: PaginationQueryDto) {
    const cursor = decodeCursor(q.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      await this.find(tx, authz, id);
      const rows = await tx.connectorJob.findMany({
        where: { tenantId: authz.tenantId, connectorId: id, ...afterCursor(cursor, 'id', 'desc') },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
      });
      return toPage(rows, q.limit, (r) => r, jobView);
    });
  }

  private async find(
    tx: DbTransaction,
    authz: AuthorizationContext,
    id: string,
  ): Promise<Connector> {
    const row = await tx.connector.findFirst({
      where: { tenantId: authz.tenantId, organizationId: org(authz), id },
    });
    if (!row) throw new NotFoundException();
    return row;
  }
}

function org(authz: AuthorizationContext): string {
  return authz.organizationId ?? '';
}

function connectorView(row: Connector) {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    description: row.description,
    status: row.status,
    health: row.health,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    healthChangedAt: row.healthChangedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function instanceView(row: ConnectorInstance) {
  return {
    id: row.id,
    hostname: row.hostname,
    status: row.status,
    certSerial: row.certSerial,
    certFingerprint: row.certFingerprint,
    certNotAfter: row.certNotAfter.toISOString(),
    agentVersion: row.agentVersion,
    os: row.os,
    arch: row.arch,
    lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null,
    integrationHealth: row.integrationHealth,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function jobView(row: ConnectorJob) {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    integrationId: row.integrationId,
    deploymentId: row.deploymentId,
    attempts: row.attempts,
    leasedByInstanceId: row.leasedByInstanceId,
    leaseExpiresAt: row.leaseExpiresAt?.toISOString() ?? null,
    errorCode: row.errorCode,
    result: row.result,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}
