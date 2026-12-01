import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DbRoleScope, MemberStatus, UserKind, TenantKind, isUniqueViolation } from '@sep/database';
import { Permission, SystemRoleKey } from '@sep/shared-types';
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
import { canDelegate } from '../authorization/permission-evaluator';
import type { CreateRoleAssignmentDto, RoleAssignmentDto } from './dto/tenancy.dto';
import { toRoleAssignmentDto } from './mappers';
import {
  countOwners,
  lockTenant,
  lastOwner,
  notAllowed,
  rolePermissions,
  unprocessable,
} from './tenancy-rules';

@Injectable()
export class RoleAssignmentsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly authorization: AuthorizationService,
    private readonly events: DomainEventBus,
  ) {}

  list(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<RoleAssignmentDto>> {
    const cursor = decodeCursor(query.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.memberRole.findMany({
        where: { tenantId: authz.tenantId, ...afterCursor(cursor, 'id') },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      return toPage(rows, query.limit, (r) => r, toRoleAssignmentDto);
    });
  }

  /**
   * Grants a role. The permission check happens here (not in the guard)
   * because the target scope comes from the body: the actor needs
   * `role.assign` at the target scope and must hold every permission of the
   * role there (no escalation).
   */
  async create(
    tenantId: string,
    actor: AuthenticatedPrincipal,
    dto: CreateRoleAssignmentDto,
    meta: RequestMeta,
  ): Promise<RoleAssignmentDto> {
    const result = await this.db.tenant(tenantId, actor.userId, async (tx) => {
      const role = await rolePermissions(tx, dto.roleKey);
      if (!role) throw unprocessable('Unknown role');
      if (role.scope !== dto.scopeType)
        throw unprocessable('Role scope does not match the target scope');
      if (dto.scopeType === 'TENANT' && dto.scopeId)
        throw unprocessable('scopeId must be omitted for TENANT scope');
      if (dto.scopeType !== 'TENANT' && !dto.scopeId) throw unprocessable('scopeId is required');
      if (role.key === SystemRoleKey.TENANT_OWNER && dto.principalType !== 'user') {
        throw notAllowed('Owners must be individual users');
      }

      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
      if (tenant.kind === TenantKind.INDIVIDUAL) {
        throw notAllowed('Roles cannot be assigned in personal workspaces');
      }

      const organizationId = dto.scopeType === 'ORGANIZATION' ? (dto.scopeId ?? null) : null;
      const teamId = dto.scopeType === 'TEAM' ? (dto.scopeId ?? null) : null;
      const repositoryId = dto.scopeType === 'REPOSITORY' ? (dto.scopeId ?? null) : null;
      const actorContext = await this.authorization.assertInTx(
        tx,
        actor.userId,
        { tenantId, organizationId, teamId, repositoryId },
        Permission.ROLE_ASSIGN,
      );
      if (!canDelegate(actorContext.permissions, role.permissions)) throw new ForbiddenException();

      if (dto.principalType === 'user') {
        const member = await tx.tenantMember.findUnique({
          where: { tenantId_userId: { tenantId, userId: dto.principalId } },
        });
        if (!member || member.status !== MemberStatus.ACTIVE) {
          throw unprocessable('User is not a member of this workspace');
        }
        if (role.key === SystemRoleKey.TENANT_OWNER) {
          const target = await tx.user.findUnique({
            where: { id: dto.principalId },
            select: { kind: true },
          });
          if (target?.kind === UserKind.SERVICE_ACCOUNT) {
            throw unprocessable('Service accounts cannot own a workspace');
          }
        }
      } else {
        const team = await tx.team.findUnique({
          where: { tenantId_id: { tenantId, id: dto.principalId } },
        });
        if (!team) throw unprocessable('Team does not exist in this workspace');
      }

      let assignment;
      try {
        assignment = await tx.memberRole.create({
          data: {
            tenantId,
            roleKey: role.key,
            scope: role.scope,
            userId: dto.principalType === 'user' ? dto.principalId : null,
            principalTeamId: dto.principalType === 'team' ? dto.principalId : null,
            organizationId,
            teamId,
            repositoryId,
            principalKey: dto.principalId,
            scopeKey: dto.scopeId ?? tenantId,
            createdByUserId: actor.userId,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException('Role is already assigned');
        throw error;
      }
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: actor.userId,
          action: AuditAction.ROLE_ASSIGNED,
          targetType: 'role_assignment',
          targetId: assignment.id,
          metadata: {
            roleKey: role.key,
            principalType: dto.principalType,
            principalId: dto.principalId,
            scope: role.scope,
            scopeId: dto.scopeId ?? tenantId,
          },
        },
        meta,
      );
      return toRoleAssignmentDto(assignment);
    });
    this.events.publish({
      type: 'tenant.access_changed',
      tenantId: tenantId,
      reason: 'role.assigned',
      correlationId: meta.requestId,
    });
    return result;
  }

  async delete(
    tenantId: string,
    actor: AuthenticatedPrincipal,
    assignmentId: string,
    meta: RequestMeta,
  ): Promise<void> {
    const result = await this.db.tenant(tenantId, actor.userId, async (tx) => {
      await lockTenant(tx, tenantId);
      const assignment = await tx.memberRole.findUnique({ where: { id: assignmentId } });
      if (!assignment || assignment.tenantId !== tenantId) throw new NotFoundException();

      const actorContext = await this.authorization.assertInTx(
        tx,
        actor.userId,
        {
          tenantId,
          organizationId: assignment.organizationId,
          teamId: assignment.teamId,
          repositoryId: assignment.repositoryId,
        },
        Permission.ROLE_ASSIGN,
      );
      const role = await rolePermissions(tx, assignment.roleKey);
      if (!role || !canDelegate(actorContext.permissions, role.permissions)) {
        throw new ForbiddenException();
      }
      if (
        assignment.roleKey === SystemRoleKey.TENANT_OWNER &&
        assignment.scope === DbRoleScope.TENANT &&
        (await countOwners(tx, tenantId)) <= 1
      ) {
        throw lastOwner();
      }

      await tx.memberRole.delete({ where: { id: assignment.id } });
      await this.audit.record(
        tx,
        {
          tenantId,
          actorUserId: actor.userId,
          action: AuditAction.ROLE_REVOKED,
          targetType: 'role_assignment',
          targetId: assignment.id,
          metadata: { roleKey: assignment.roleKey, principalId: assignment.principalKey },
        },
        meta,
      );
    });
    this.events.publish({
      type: 'tenant.access_changed',
      tenantId: tenantId,
      reason: 'role.revoked',
      correlationId: meta.requestId,
    });
    return result;
  }
}
