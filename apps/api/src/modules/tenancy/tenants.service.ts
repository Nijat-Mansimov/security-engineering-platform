import { randomUUID } from 'node:crypto';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { MemberStatus, TenantKind, isUniqueViolation } from '@sep/database';
import { ConflictException } from '@nestjs/common';
import { DomainEventBus } from '../../common/events/domain-events';
import { ErrorCode } from '@sep/shared-types';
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
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuditAction, AuditService } from '../audit/audit.service';
import { isValidHandle } from '../identity/handles';
import type {
  CreatedWorkspaceDto,
  CreateOrganizationDto,
  OrganizationDto,
  RenameOrganizationDto,
  TenantDto,
  UpdateOrganizationDto,
  UpdateTenantDto,
} from './dto/tenancy.dto';
import { toOrganizationDto, toTenantDto } from './mappers';
import { notAllowed } from './tenancy-rules';
import { WorkspaceService } from './workspace.service';

@Injectable()
export class TenantsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly workspaces: WorkspaceService,
    private readonly audit: AuditService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly events: DomainEventBus,
  ) {}

  /** Workspaces the user belongs to (user context: RLS shows own memberships only). */
  listForUser(userId: string, query: PaginationQueryDto): Promise<Page<TenantDto>> {
    const cursor = decodeCursor(query.cursor);
    return this.db.user(userId, async (tx) => {
      const rows = await tx.tenantMember.findMany({
        where: { userId, status: MemberStatus.ACTIVE, ...afterCursor(cursor, 'tenantId') },
        orderBy: [{ createdAt: 'asc' }, { tenantId: 'asc' }],
        take: query.limit + 1,
        include: { tenant: true },
      });
      return toPage(
        rows,
        query.limit,
        (row) => ({ createdAt: row.createdAt, id: row.tenantId }),
        (row) => toTenantDto(row.tenant),
      );
    });
  }

  get(authz: AuthorizationContext, userId: string): Promise<TenantDto> {
    return this.db.tenant(authz.tenantId, userId, async (tx) =>
      toTenantDto(await tx.tenant.findUniqueOrThrow({ where: { id: authz.tenantId } })),
    );
  }

  update(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: UpdateTenantDto,
    meta: RequestMeta,
  ): Promise<TenantDto> {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const tenant = await tx.tenant.update({
        where: { id: authz.tenantId },
        data: { name: dto.name },
      });
      await this.audit.record(
        tx,
        {
          tenantId: tenant.id,
          actorUserId: actor.userId,
          action: AuditAction.TENANT_UPDATED,
          targetType: 'tenant',
          targetId: tenant.id,
          metadata: { fields: ['name'] },
        },
        meta,
      );
      return toTenantDto(tenant);
    });
  }

  /** Creates a new team workspace (tenant + organization) owned by the actor. */
  async createTeamWorkspace(
    actor: AuthenticatedPrincipal,
    dto: CreateOrganizationDto,
    meta: RequestMeta,
  ): Promise<CreatedWorkspaceDto> {
    if (!isValidHandle(dto.slug)) throw notAllowed('This slug is reserved');

    const owned = await this.db.user(actor.userId, (tx) =>
      tx.tenant.count({
        where: { createdByUserId: actor.userId, kind: { not: TenantKind.INDIVIDUAL } },
      }),
    );
    if (owned >= this.config.TENANT_CREATION_LIMIT_PER_USER) {
      throw new ForbiddenException({
        code: ErrorCode.OPERATION_NOT_ALLOWED,
        message: 'Workspace creation limit reached',
      });
    }

    const tenantId = randomUUID();
    return this.db.tenant(tenantId, actor.userId, async (tx) => {
      const { tenant, organization } = await this.workspaces.create(
        tx,
        {
          tenantId,
          kind: TenantKind.TEAM,
          slug: dto.slug,
          name: dto.name,
          description: dto.description ?? null,
          ownerUserId: actor.userId,
        },
        meta,
      );
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: actor.userId,
          action: AuditAction.ORGANIZATION_CREATED,
          targetType: 'organization',
          targetId: organization.id,
          metadata: { slug: organization.slug },
        },
        meta,
      );
      return { tenant: toTenantDto(tenant), organization: toOrganizationDto(organization) };
    });
  }

  listOrganizations(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<OrganizationDto>> {
    const cursor = decodeCursor(query.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.organization.findMany({
        where: { tenantId: authz.tenantId, ...afterCursor(cursor, 'id') },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      return toPage(rows, query.limit, (r) => r, toOrganizationDto);
    });
  }

  getOrganization(authz: AuthorizationContext, userId: string): Promise<OrganizationDto> {
    return this.db.tenant(authz.tenantId, userId, async (tx) =>
      toOrganizationDto(
        await tx.organization.findUniqueOrThrow({
          where: { tenantId_id: { tenantId: authz.tenantId, id: authz.organizationId ?? '' } },
        }),
      ),
    );
  }

  updateOrganization(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: UpdateOrganizationDto,
    meta: RequestMeta,
  ): Promise<OrganizationDto> {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const organization = await tx.organization.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id: authz.organizationId ?? '' } },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.description !== undefined ? { description: dto.description || null } : {}),
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.ORGANIZATION_UPDATED,
          targetType: 'organization',
          targetId: organization.id,
          metadata: { fields: Object.keys(dto) },
        },
        meta,
      );
      return toOrganizationDto(organization);
    });
  }

  /**
   * Changes an organization slug (its URL namespace). Repository owner slugs
   * follow through `ON UPDATE CASCADE`; a single-organization team workspace
   * keeps its tenant slug in sync. Personal workspaces keep the username.
   * Old URLs are not redirected.
   */
  async renameOrganization(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: RenameOrganizationDto,
    meta: RequestMeta,
  ): Promise<OrganizationDto> {
    if (!isValidHandle(dto.slug)) throw notAllowed('This slug is reserved');
    const organizationId = authz.organizationId ?? '';
    let oldSlug = '';
    const organization = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: authz.tenantId } });
      if (tenant.kind === TenantKind.INDIVIDUAL) {
        throw notAllowed('Personal workspaces are named after their owner');
      }
      const current = await tx.organization.findUniqueOrThrow({
        where: { tenantId_id: { tenantId: authz.tenantId, id: organizationId } },
      });
      oldSlug = current.slug;
      if (current.slug === dto.slug) return current;
      try {
        const updated = await tx.organization.update({
          where: { id: current.id },
          data: { slug: dto.slug },
        });
        if (tenant.slug === current.slug) {
          await tx.tenant.update({ where: { id: tenant.id }, data: { slug: dto.slug } });
        }
        await this.audit.record(
          tx,
          {
            tenantId: authz.tenantId,
            actorUserId: actor.userId,
            action: AuditAction.ORGANIZATION_RENAMED,
            targetType: 'organization',
            targetId: current.id,
            metadata: { from: current.slug, to: dto.slug },
          },
          meta,
        );
        return updated;
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException('This slug is already taken');
        throw error;
      }
    });
    if (oldSlug !== dto.slug) {
      this.events.publish({
        type: 'organization.renamed',
        tenantId: authz.tenantId,
        organizationId,
        newSlug: dto.slug,
        correlationId: meta.requestId,
      });
    }
    return toOrganizationDto(organization);
  }
}
