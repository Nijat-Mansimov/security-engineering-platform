import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DbRoleScope,
  MemberStatus,
  RepositoryStatus,
  RepositoryVisibility,
  TenantKind,
  allowRepositoryTransferTo,
  isUniqueViolation,
  setDbContext,
  type DbTransaction,
  type Prisma,
  type Repository,
} from '@sep/database';
import { Permission, SystemRoleKey } from '@sep/shared-types';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import { DomainEventBus } from '../../common/events/domain-events';
import {
  afterCursor,
  decodeCursor,
  decodePageCursor,
  pageResult,
  toPage,
  type Page,
  type PaginationQueryDto,
} from '../../common/pagination/pagination';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuditAction, AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { notAllowed } from '../tenancy/tenancy-rules';
import type {
  CreateRepositoryDto,
  ForkRepositoryDto,
  RepositoryDto,
  RepositorySearchQueryDto,
  TransferRepositoryDto,
  UpdateRepositoryDto,
} from './dto/git.dto';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { forgejoCall } from './forgejo-errors';
import { GitAccessSyncService } from './git-access-sync.service';
import { GitInfrastructureService, type GitInstanceHandle } from './git-infrastructure.service';

export const RepositoryAuditAction = {
  CREATED: 'repository.created',
  UPDATED: 'repository.updated',
  DELETED: 'repository.deleted',
  ARCHIVED: 'repository.archived',
  UNARCHIVED: 'repository.unarchived',
  FORKED: 'repository.forked',
  TRANSFERRED_IN: 'repository.transferred_in',
  TRANSFERRED_OUT: 'repository.transferred_out',
} as const;

@Injectable()
export class RepositoriesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly git: GitInfrastructureService,
    private readonly accessSync: GitAccessSyncService,
    private readonly audit: AuditService,
    private readonly authorization: AuthorizationService,
    private readonly events: DomainEventBus,
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementService,
  ) {}

  toDto(repository: Repository): RepositoryDto {
    return {
      id: repository.id,
      tenantId: repository.tenantId,
      organizationId: repository.organizationId,
      owner: repository.ownerSlug,
      name: repository.name,
      fullName: `${repository.ownerSlug}/${repository.name}`,
      description: repository.description,
      visibility: repository.visibility,
      status: repository.status,
      defaultBranch: repository.defaultBranch,
      forkedFromId: repository.forkedFromId,
      cloneUrls: this.git.cloneUrls(repository),
      createdAt: repository.createdAt.toISOString(),
      updatedAt: repository.updatedAt.toISOString(),
    };
  }

  /** Loads a repository inside the caller's tenant transaction. */
  static async load(
    tx: DbTransaction,
    tenantId: string,
    repositoryId: string,
  ): Promise<Repository> {
    const repository = await tx.repository.findUnique({
      where: { tenantId_id: { tenantId, id: repositoryId } },
    });
    if (!repository) throw new NotFoundException();
    return repository;
  }

  async create(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateRepositoryDto,
    meta: RequestMeta,
  ): Promise<RepositoryDto> {
    const organizationId = authz.organizationId;
    if (!organizationId) throw new NotFoundException();
    const repository = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const organization = await tx.organization.findUniqueOrThrow({
        where: { tenantId_id: { tenantId: authz.tenantId, id: organizationId } },
      });
      await this.assertNameFree(tx, organization.slug, dto.name);
      await this.entitlements.assertRepositoryAllowedInTx(
        tx,
        authz.tenantId,
        dto.visibility ?? RepositoryVisibility.PRIVATE,
        true,
      );
      const instance = await this.git.instanceForTenant(tx, authz.tenantId);
      const gitOrg = await this.git.ensureForgejoOrganization(
        tx,
        authz.tenantId,
        organization,
        instance,
      );
      const visibility = dto.visibility ?? RepositoryVisibility.PRIVATE;
      const forgejoRepo = await forgejoCall(() =>
        instance.client.createOrgRepo(gitOrg.forgejoName, {
          name: dto.name,
          description: dto.description,
          private: visibility === RepositoryVisibility.PRIVATE,
          autoInit: dto.autoInit ?? true,
          defaultBranch: dto.defaultBranch ?? 'main',
        }),
      );
      return this.compensateOnFailure(instance, gitOrg.forgejoName, forgejoRepo.name, async () => {
        const created = await tx.repository.create({
          data: {
            tenantId: authz.tenantId,
            organizationId,
            ownerSlug: organization.slug,
            name: dto.name,
            nameKey: dto.name.toLowerCase(),
            description: dto.description ?? null,
            visibility,
            defaultBranch: forgejoRepo.default_branch || (dto.defaultBranch ?? 'main'),
            gitInstanceId: instance.id,
            forgejoRepoId: forgejoRepo.id,
            forgejoOwner: gitOrg.forgejoName,
            forgejoName: forgejoRepo.name,
            createdByUserId: actor.userId,
          },
        });
        await this.grantCreatorAdmin(tx, created, actor.userId);
        await this.audit.record(
          tx,
          {
            tenantId: authz.tenantId,
            actorUserId: actor.userId,
            action: RepositoryAuditAction.CREATED as AuditAction,
            targetType: 'repository',
            targetId: created.id,
            metadata: { name: created.name, visibility: created.visibility },
          },
          meta,
        );
        return created;
      });
    });
    await this.accessSync.syncNow(authz.tenantId, repository.id, meta.requestId);
    this.events.publish({
      type: 'repository.created',
      tenantId: authz.tenantId,
      repositoryId: repository.id,
      correlationId: meta.requestId,
    });
    return this.toDto(repository);
  }

  async list(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<RepositoryDto>> {
    const cursor = decodeCursor(query.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      // Organization-wide read (tenant/org roles) sees everything; otherwise
      // only repositories granted directly (user or team) or public ones.
      let visibleFilter = {};
      if (!authz.permissions.has(Permission.REPOSITORY_READ)) {
        const teamIds = (
          await tx.teamMember.findMany({
            where: { tenantId: authz.tenantId, userId },
            select: { teamId: true },
          })
        ).map((t) => t.teamId);
        const grants = await tx.memberRole.findMany({
          where: {
            tenantId: authz.tenantId,
            scope: DbRoleScope.REPOSITORY,
            OR: [{ userId }, ...(teamIds.length ? [{ principalTeamId: { in: teamIds } }] : [])],
          },
          select: { repositoryId: true },
        });
        visibleFilter = {
          OR: [
            {
              id: {
                in: grants.map((g) => g.repositoryId).filter((id): id is string => id !== null),
              },
            },
            { visibility: RepositoryVisibility.PUBLIC },
          ],
        };
      }
      const rows = await tx.repository.findMany({
        where: {
          AND: [
            { tenantId: authz.tenantId, organizationId: authz.organizationId ?? '' },
            visibleFilter,
            afterCursor(cursor, 'id'),
          ],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      return toPage(
        rows,
        query.limit,
        (r) => r,
        (r) => this.toDto(r),
      );
    });
  }

  get(authz: AuthorizationContext, userId: string): Promise<RepositoryDto> {
    return this.db.tenant(authz.tenantId, userId, async (tx) =>
      this.toDto(await RepositoriesService.load(tx, authz.tenantId, authz.repositoryId ?? '')),
    );
  }

  /**
   * Platform-wide repository search: public repositories plus the caller's own
   * personal-workspace repositories. Private repositories of team workspaces
   * are not searched here (repository-level grants apply; use the workspace).
   */
  async search(userId: string, query: RepositorySearchQueryDto): Promise<Page<RepositoryDto>> {
    const page = decodePageCursor(query.cursor);
    const q = query.q?.trim();
    return this.db.user(userId, async (tx) => {
      const personal = await tx.tenantMember.findFirst({
        where: { userId, status: MemberStatus.ACTIVE, tenant: { kind: TenantKind.INDIVIDUAL } },
        select: { tenantId: true },
      });
      const where: Prisma.RepositoryWhereInput = {
        AND: [
          {
            OR: [
              { visibility: RepositoryVisibility.PUBLIC },
              ...(personal ? [{ tenantId: personal.tenantId }] : []),
            ],
          },
          ...(query.owner ? [{ ownerSlug: query.owner }] : []),
          ...(q
            ? [
                {
                  OR: [
                    { nameKey: { contains: q.toLowerCase() } },
                    { ownerSlug: { contains: q.toLowerCase() } },
                    { description: { contains: q, mode: 'insensitive' as const } },
                  ],
                },
              ]
            : []),
        ],
      };
      const [rows, total] = await Promise.all([
        tx.repository.findMany({
          where,
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          skip: (page - 1) * query.limit,
          take: query.limit,
        }),
        tx.repository.count({ where }),
      ]);
      return pageResult(
        rows.map((r) => this.toDto(r)),
        page,
        query.limit,
        total,
      );
    });
  }

  /** Resolves "owner/name" for the caller (own tenants + public repositories). */
  async findByPath(userId: string, owner: string, name: string): Promise<RepositoryDto> {
    const repository = await this.db.user(userId, (tx) =>
      tx.repository.findUnique({
        where: { ownerSlug_nameKey: { ownerSlug: owner, nameKey: name.toLowerCase() } },
      }),
    );
    if (!repository) throw new NotFoundException();
    return this.toDto(repository);
  }

  async update(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: UpdateRepositoryDto,
    meta: RequestMeta,
  ): Promise<RepositoryDto> {
    const repository = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const current = await RepositoriesService.load(tx, authz.tenantId, authz.repositoryId ?? '');
      if (
        dto.visibility &&
        dto.visibility !== RepositoryVisibility.PUBLIC &&
        current.visibility === RepositoryVisibility.PUBLIC
      ) {
        await this.entitlements.assertRepositoryAllowedInTx(
          tx,
          authz.tenantId,
          dto.visibility,
          false,
        );
      }
      if (dto.name && dto.name.toLowerCase() !== current.nameKey) {
        await this.assertNameFree(tx, current.ownerSlug, dto.name);
      }
      const updated = await tx.repository.update({
        where: { id: current.id },
        data: {
          ...(dto.name
            ? { name: dto.name, nameKey: dto.name.toLowerCase(), forgejoName: dto.name }
            : {}),
          ...(dto.description !== undefined ? { description: dto.description || null } : {}),
          ...(dto.visibility ? { visibility: dto.visibility } : {}),
          ...(dto.defaultBranch ? { defaultBranch: dto.defaultBranch } : {}),
        },
      });
      const instance = await this.git.instance(current.gitInstanceId);
      await forgejoCall(() =>
        instance.client.editRepo(current.forgejoOwner, current.forgejoName, {
          ...(dto.name ? { name: dto.name } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.visibility ? { private: dto.visibility === RepositoryVisibility.PRIVATE } : {}),
          ...(dto.defaultBranch ? { default_branch: dto.defaultBranch } : {}),
        }),
      );
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: RepositoryAuditAction.UPDATED as AuditAction,
          targetType: 'repository',
          targetId: current.id,
          metadata: {
            fields: Object.keys(dto),
            ...(dto.visibility ? { visibility: dto.visibility } : {}),
          },
        },
        meta,
      );
      return updated;
    });
    this.events.publish({
      type: 'repository.changed',
      tenantId: authz.tenantId,
      repositoryId: repository.id,
      correlationId: meta.requestId,
    });
    return this.toDto(repository);
  }

  async setArchived(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    archived: boolean,
    meta: RequestMeta,
  ): Promise<RepositoryDto> {
    const repository = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const current = await RepositoriesService.load(tx, authz.tenantId, authz.repositoryId ?? '');
      const updated = await tx.repository.update({
        where: { id: current.id },
        data: { status: archived ? RepositoryStatus.ARCHIVED : RepositoryStatus.ACTIVE },
      });
      const instance = await this.git.instance(current.gitInstanceId);
      await forgejoCall(() =>
        instance.client.editRepo(current.forgejoOwner, current.forgejoName, { archived }),
      );
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: (archived
            ? RepositoryAuditAction.ARCHIVED
            : RepositoryAuditAction.UNARCHIVED) as AuditAction,
          targetType: 'repository',
          targetId: current.id,
        },
        meta,
      );
      return updated;
    });
    return this.toDto(repository);
  }

  async delete(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    meta: RequestMeta,
  ): Promise<void> {
    await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const current = await RepositoriesService.load(tx, authz.tenantId, authz.repositoryId ?? '');
      await tx.repository.delete({ where: { id: current.id } });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: RepositoryAuditAction.DELETED as AuditAction,
          targetType: 'repository',
          targetId: current.id,
          metadata: { name: current.name },
        },
        meta,
      );
      // Last step: if Forgejo fails the transaction rolls back and nothing is lost.
      const instance = await this.git.instance(current.gitInstanceId);
      await forgejoCall(() =>
        instance.client.deleteRepo(current.forgejoOwner, current.forgejoName),
      );
    });
  }

  /**
   * Forks into an organization the caller can create repositories in. Private
   * repositories can only be forked within their own workspace, so forking
   * can never move private code into another tenant.
   */
  async fork(
    sourceAuthz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: ForkRepositoryDto,
    meta: RequestMeta,
  ): Promise<RepositoryDto> {
    const source = await this.db.tenant(sourceAuthz.tenantId, actor.userId, (tx) =>
      RepositoriesService.load(tx, sourceAuthz.tenantId, sourceAuthz.repositoryId ?? ''),
    );
    if (source.visibility === RepositoryVisibility.PRIVATE && dto.tenantId !== source.tenantId) {
      throw notAllowed('Private repositories can only be forked within their workspace');
    }

    const target = await this.authorization.resolve(actor.userId, {
      tenantId: dto.tenantId,
      organizationId: dto.organizationId,
    });
    if (target.outcome === 'not_found') throw new NotFoundException();
    if (!target.context.permissions.has(Permission.REPOSITORY_CREATE))
      throw new ForbiddenException();

    const name = dto.name ?? source.name;
    const fork = await this.db.tenant(dto.tenantId, actor.userId, async (tx) => {
      const organization = await tx.organization.findUniqueOrThrow({
        where: { tenantId_id: { tenantId: dto.tenantId, id: dto.organizationId } },
      });
      await this.assertNameFree(tx, organization.slug, name);
      await this.entitlements.assertRepositoryAllowedInTx(
        tx,
        dto.tenantId,
        source.visibility,
        true,
      );
      const instance = await this.git.instanceForTenant(tx, dto.tenantId);
      if (instance.id !== source.gitInstanceId)
        throw notAllowed('Cross-instance forks are not supported');
      const gitOrg = await this.git.ensureForgejoOrganization(
        tx,
        dto.tenantId,
        organization,
        instance,
      );
      const forgejoRepo = await forgejoCall(() =>
        instance.client.forkRepo(source.forgejoOwner, source.forgejoName, gitOrg.forgejoName, name),
      );
      return this.compensateOnFailure(instance, gitOrg.forgejoName, forgejoRepo.name, async () => {
        const created = await tx.repository.create({
          data: {
            tenantId: dto.tenantId,
            organizationId: organization.id,
            ownerSlug: organization.slug,
            name,
            nameKey: name.toLowerCase(),
            description: source.description,
            visibility: forgejoRepo.private
              ? RepositoryVisibility.PRIVATE
              : RepositoryVisibility.PUBLIC,
            defaultBranch: forgejoRepo.default_branch || source.defaultBranch,
            forkedFromId: source.id,
            gitInstanceId: instance.id,
            forgejoRepoId: forgejoRepo.id,
            forgejoOwner: gitOrg.forgejoName,
            forgejoName: forgejoRepo.name,
            createdByUserId: actor.userId,
          },
        });
        await this.grantCreatorAdmin(tx, created, actor.userId);
        await this.audit.record(
          tx,
          {
            tenantId: dto.tenantId,
            actorUserId: actor.userId,
            action: RepositoryAuditAction.FORKED as AuditAction,
            targetType: 'repository',
            targetId: created.id,
            metadata: {
              sourceRepositoryId: source.id,
              sourceTenantId: source.tenantId,
              sameTenant: source.tenantId === dto.tenantId,
            },
          },
          meta,
        );
        return created;
      });
    });
    await this.accessSync.syncNow(dto.tenantId, fork.id, meta.requestId);
    this.events.publish({
      type: 'repository.created',
      tenantId: dto.tenantId,
      repositoryId: fork.id,
      correlationId: meta.requestId,
    });
    return this.toDto(fork);
  }

  /**
   * Moves a repository to another organization — in the same workspace or in
   * another one where the actor may create repositories. Cross-workspace moves
   * run in ONE transaction that switches the RLS context: repository-scoped
   * role assignments of the source workspace are removed, and the row's
   * tenant changes through the narrowly scoped `repositories_transfer` policy,
   * keeping its id (forks and history stay linked). Forgejo is called last.
   */
  async transfer(
    sourceAuthz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: TransferRepositoryDto,
    meta: RequestMeta,
  ): Promise<RepositoryDto> {
    const target = await this.authorization.resolve(actor.userId, {
      tenantId: dto.tenantId,
      organizationId: dto.organizationId,
    });
    if (target.outcome === 'not_found') throw new NotFoundException();
    if (!target.context.permissions.has(Permission.REPOSITORY_CREATE))
      throw new ForbiddenException();

    const sourceTenantId = sourceAuthz.tenantId;
    const repositoryId = sourceAuthz.repositoryId ?? '';
    const crossTenant = dto.tenantId !== sourceTenantId;

    const moved = await this.prisma.$transaction(
      async (tx) => {
        await setDbContext(tx, { tenantId: sourceTenantId, userId: actor.userId });
        const source = await RepositoriesService.load(tx, sourceTenantId, repositoryId);
        if (source.organizationId === dto.organizationId)
          throw notAllowed('Repository already belongs to this organization');

        await setDbContext(tx, { tenantId: dto.tenantId, userId: actor.userId });
        const organization = await tx.organization.findUniqueOrThrow({
          where: { tenantId_id: { tenantId: dto.tenantId, id: dto.organizationId } },
        });
        await this.assertNameFree(tx, organization.slug, source.name);
        if (dto.tenantId !== sourceTenantId) {
          await this.entitlements.assertRepositoryAllowedInTx(
            tx,
            dto.tenantId,
            source.visibility,
            true,
          );
        }
        const instance = await this.git.instanceForTenant(tx, dto.tenantId);
        if (instance.id !== source.gitInstanceId)
          throw notAllowed('Cross-instance transfers are not supported');
        const gitOrg = await this.git.ensureForgejoOrganization(
          tx,
          dto.tenantId,
          organization,
          instance,
        );

        await setDbContext(tx, { tenantId: sourceTenantId, userId: actor.userId });
        if (crossTenant) {
          // Source-workspace grants make no sense in the target workspace.
          await tx.memberRole.deleteMany({
            where: { tenantId: sourceTenantId, repositoryId: source.id },
          });
          await allowRepositoryTransferTo(tx, dto.tenantId);
          await this.audit.record(
            tx,
            {
              tenantId: sourceTenantId,
              actorUserId: actor.userId,
              action: RepositoryAuditAction.TRANSFERRED_OUT as AuditAction,
              targetType: 'repository',
              targetId: source.id,
              metadata: { targetTenantId: dto.tenantId, targetOrganizationId: dto.organizationId },
            },
            meta,
          );
        }
        // updateMany: no RETURNING — the moved row is (correctly) not readable
        // in the source context any more.
        const result = await tx.repository.updateMany({
          where: { id: source.id, tenantId: sourceTenantId },
          data: {
            tenantId: dto.tenantId,
            organizationId: organization.id,
            ownerSlug: organization.slug,
            forgejoOwner: gitOrg.forgejoName,
          },
        });
        if (result.count !== 1) throw new NotFoundException();

        await setDbContext(tx, { tenantId: dto.tenantId, userId: actor.userId });
        const updated = await RepositoriesService.load(tx, dto.tenantId, source.id);
        if (crossTenant) await this.grantCreatorAdmin(tx, updated, actor.userId);
        await this.audit.record(
          tx,
          {
            tenantId: dto.tenantId,
            actorUserId: actor.userId,
            action: RepositoryAuditAction.TRANSFERRED_IN as AuditAction,
            targetType: 'repository',
            targetId: source.id,
            metadata: {
              sourceTenantId,
              sourceOrganizationId: source.organizationId,
              fullName: `${organization.slug}/${updated.name}`,
            },
          },
          meta,
        );
        await forgejoCall(() =>
          instance.client.transferRepo(source.forgejoOwner, source.forgejoName, gitOrg.forgejoName),
        );
        return updated;
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
    await this.accessSync.syncNow(dto.tenantId, moved.id, meta.requestId);
    this.events.publish({
      type: 'repository.changed',
      tenantId: dto.tenantId,
      repositoryId: moved.id,
      correlationId: meta.requestId,
    });
    return this.toDto(moved);
  }

  private async assertNameFree(tx: DbTransaction, ownerSlug: string, name: string): Promise<void> {
    // Checked in the user/public view would leak private names of other
    // tenants; owner slugs are tenant-unique, so the tenant view is complete.
    const existing = await tx.repository.findUnique({
      where: { ownerSlug_nameKey: { ownerSlug, nameKey: name.toLowerCase() } },
      select: { id: true },
    });
    if (existing) throw new ConflictException('A repository with this name already exists');
  }

  private async grantCreatorAdmin(tx: DbTransaction, repository: Repository, userId: string) {
    await tx.memberRole.create({
      data: {
        tenantId: repository.tenantId,
        roleKey: SystemRoleKey.REPOSITORY_ADMIN,
        scope: DbRoleScope.REPOSITORY,
        userId,
        repositoryId: repository.id,
        principalKey: userId,
        scopeKey: repository.id,
        createdByUserId: userId,
      },
    });
  }

  /** Deletes the just-created Forgejo repository if the database step fails. */
  private async compensateOnFailure<T>(
    instance: GitInstanceHandle,
    owner: string,
    name: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      await instance.client.deleteRepo(owner, name).catch(() => undefined);
      if (isUniqueViolation(error))
        throw new ConflictException('A repository with this name already exists');
      throw error;
    }
  }
}
