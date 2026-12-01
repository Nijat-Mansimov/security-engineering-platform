import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DbRoleScope, UserStatus, isUniqueViolation, type DbTransaction } from '@sep/database';
import { SystemRoleKey } from '@sep/shared-types';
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
import { DomainEventBus } from '../../common/events/domain-events';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuditAction, AuditService } from '../audit/audit.service';
import { AuthorizationService } from '../authorization/authorization.service';
import type { AddTeamMemberDto, CreateTeamDto, TeamDto, TeamMemberDto } from './dto/tenancy.dto';
import { toTeamDto } from './mappers';
import { assertCanDelegateAssignments, unprocessable } from './tenancy-rules';

function requireIds(authz: AuthorizationContext) {
  if (!authz.organizationId) throw new NotFoundException();
  return { tenantId: authz.tenantId, organizationId: authz.organizationId, teamId: authz.teamId };
}

@Injectable()
export class TeamsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly authorization: AuthorizationService,
    private readonly events: DomainEventBus,
  ) {}

  create(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateTeamDto,
    meta: RequestMeta,
  ): Promise<TeamDto> {
    const { tenantId, organizationId } = requireIds(authz);
    return this.db.tenant(tenantId, actor.userId, async (tx) => {
      let team;
      try {
        team = await tx.team.create({
          data: {
            tenantId,
            organizationId,
            slug: dto.slug,
            name: dto.name,
            description: dto.description ?? null,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException('Team slug already exists');
        throw error;
      }
      // The creator maintains the new team.
      await this.addMembership(
        tx,
        tenantId,
        team.id,
        actor.userId,
        actor.userId,
        SystemRoleKey.TEAM_MAINTAINER,
      );
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: actor.userId,
          action: AuditAction.TEAM_CREATED,
          targetType: 'team',
          targetId: team.id,
          metadata: { slug: team.slug, organizationId },
        },
        meta,
      );
      return toTeamDto(team);
    });
  }

  list(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<TeamDto>> {
    const { tenantId, organizationId } = requireIds(authz);
    const cursor = decodeCursor(query.cursor);
    return this.db.tenant(tenantId, userId, async (tx) => {
      const rows = await tx.team.findMany({
        where: { tenantId, organizationId, ...afterCursor(cursor, 'id') },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      return toPage(rows, query.limit, (r) => r, toTeamDto);
    });
  }

  get(authz: AuthorizationContext, userId: string): Promise<TeamDto> {
    const { tenantId, teamId } = requireIds(authz);
    return this.db.tenant(tenantId, userId, async (tx) =>
      toTeamDto(
        await tx.team.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: teamId ?? '' } } }),
      ),
    );
  }

  async delete(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    meta: RequestMeta,
  ): Promise<void> {
    const { tenantId, teamId } = requireIds(authz);
    const result = await this.db.tenant(tenantId, actor.userId, async (tx) => {
      const team = await tx.team.delete({ where: { tenantId_id: { tenantId, id: teamId ?? '' } } });
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: actor.userId,
          action: AuditAction.TEAM_DELETED,
          targetType: 'team',
          targetId: team.id,
          metadata: { slug: team.slug },
        },
        meta,
      );
    });
    this.events.publish({
      type: 'tenant.access_changed',
      tenantId: tenantId,
      reason: 'team.deleted',
      correlationId: meta.requestId,
    });
    return result;
  }

  listMembers(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<TeamMemberDto>> {
    const { tenantId, teamId } = requireIds(authz);
    const cursor = decodeCursor(query.cursor);
    return this.db.tenant(tenantId, userId, async (tx) => {
      const rows = await tx.teamMember.findMany({
        where: { tenantId, teamId: teamId ?? '', ...afterCursor(cursor, 'userId') },
        orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
        take: query.limit + 1,
        include: {
          member: { select: { user: { select: { id: true, username: true, displayName: true } } } },
        },
      });
      return toPage(
        rows,
        query.limit,
        (row) => ({ createdAt: row.createdAt, id: row.userId }),
        (row) => ({ user: row.member.user, addedAt: row.createdAt.toISOString() }),
      );
    });
  }

  async addMember(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: AddTeamMemberDto,
    meta: RequestMeta,
  ): Promise<TeamMemberDto> {
    const { tenantId, teamId } = requireIds(authz);
    const result = await this.db.tenant(tenantId, actor.userId, async (tx) => {
      const user = await tx.user.findUnique({
        where: { username: dto.username },
        select: { id: true, username: true, displayName: true, status: true },
      });
      const member =
        user &&
        (await tx.tenantMember.findUnique({
          where: { tenantId_userId: { tenantId, userId: user.id } },
        }));
      if (!user || user.status !== UserStatus.ACTIVE || !member) {
        throw unprocessable('User is not a member of this workspace');
      }
      let created;
      try {
        created = await this.addMembership(
          tx,
          tenantId,
          teamId ?? '',
          user.id,
          actor.userId,
          SystemRoleKey.TEAM_MEMBER,
        );
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException('User is already a team member');
        throw error;
      }
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: actor.userId,
          action: AuditAction.TEAM_MEMBER_ADDED,
          targetType: 'team',
          targetId: teamId ?? undefined,
          metadata: { userId: user.id },
        },
        meta,
      );
      return {
        user: { id: user.id, username: user.username, displayName: user.displayName },
        addedAt: created.createdAt.toISOString(),
      };
    });
    this.events.publish({
      type: 'tenant.access_changed',
      tenantId: tenantId,
      reason: 'team.member_added',
      correlationId: meta.requestId,
    });
    return result;
  }

  async removeMember(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    targetUserId: string,
    meta: RequestMeta,
  ): Promise<void> {
    const { tenantId, teamId } = requireIds(authz);
    const result = await this.db.tenant(tenantId, actor.userId, async (tx) => {
      const membership = await tx.teamMember.findUnique({
        where: { tenantId_teamId_userId: { tenantId, teamId: teamId ?? '', userId: targetUserId } },
      });
      if (!membership) throw new NotFoundException();
      const teamRoles = await tx.memberRole.findMany({
        where: { tenantId, userId: targetUserId, scope: DbRoleScope.TEAM, teamId },
      });
      await assertCanDelegateAssignments(tx, this.authorization, actor.userId, tenantId, teamRoles);
      await tx.memberRole.deleteMany({ where: { id: { in: teamRoles.map((r) => r.id) } } });
      await tx.teamMember.delete({
        where: { tenantId_teamId_userId: { tenantId, teamId: teamId ?? '', userId: targetUserId } },
      });
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: actor.userId,
          action: AuditAction.TEAM_MEMBER_REMOVED,
          targetType: 'team',
          targetId: teamId ?? undefined,
          metadata: { userId: targetUserId },
        },
        meta,
      );
    });
    this.events.publish({
      type: 'tenant.access_changed',
      tenantId: tenantId,
      reason: 'team.member_removed',
      correlationId: meta.requestId,
    });
    return result;
  }

  private async addMembership(
    tx: DbTransaction,
    tenantId: string,
    teamId: string,
    userId: string,
    actorUserId: string,
    roleKey: string,
  ) {
    const membership = await tx.teamMember.create({ data: { tenantId, teamId, userId } });
    await tx.memberRole.create({
      data: {
        tenantId,
        roleKey,
        scope: DbRoleScope.TEAM,
        userId,
        teamId,
        principalKey: userId,
        scopeKey: teamId,
        createdByUserId: actorUserId,
      },
    });
    return membership;
  }
}
