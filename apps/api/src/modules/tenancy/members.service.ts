import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DbRoleScope, TenantKind, UserKind, UserStatus, isUniqueViolation } from '@sep/database';
import { EntitlementKey, SystemRoleKey } from '@sep/shared-types';
import { EntitlementService } from '../entitlements/entitlement.service';
import { countSeats } from '../entitlements/usage-counts';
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
import type { AddMemberDto, MemberDto } from './dto/tenancy.dto';
import { toRoleAssignmentDto } from './mappers';
import {
  assertCanDelegateAssignments,
  countOwners,
  lockTenant,
  lastOwner,
  notAllowed,
  rolePermissions,
} from './tenancy-rules';

@Injectable()
export class MembersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly authorization: AuthorizationService,
    private readonly events: DomainEventBus,
    private readonly entitlements: EntitlementService,
  ) {}

  list(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<MemberDto>> {
    const cursor = decodeCursor(query.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.tenantMember.findMany({
        where: { tenantId: authz.tenantId, ...afterCursor(cursor, 'userId') },
        orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
        take: query.limit + 1,
        include: {
          user: { select: { id: true, username: true, displayName: true } },
          roleAssignments: { orderBy: { createdAt: 'asc' } },
        },
      });
      return toPage(
        rows,
        query.limit,
        (row) => ({ createdAt: row.createdAt, id: row.userId }),
        (row) => ({
          user: row.user,
          status: row.status,
          roles: row.roleAssignments.map(toRoleAssignmentDto),
          joinedAt: row.createdAt.toISOString(),
        }),
      );
    });
  }

  async add(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: AddMemberDto,
    meta: RequestMeta,
  ): Promise<MemberDto> {
    const result = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: authz.tenantId } });
      if (tenant.kind === TenantKind.INDIVIDUAL) {
        throw notAllowed('Personal workspaces cannot have additional members');
      }

      const role = await rolePermissions(tx, dto.roleKey ?? SystemRoleKey.TENANT_MEMBER);
      if (!role || role.scope !== DbRoleScope.TENANT)
        throw notAllowed('Role is not a workspace role');
      if (!canDelegate(authz.permissions, role.permissions)) throw new ForbiddenException();

      const user = await tx.user.findUnique({
        where: { username: dto.username },
        select: { id: true, username: true, displayName: true, status: true, kind: true },
      });
      if (!user || user.status !== UserStatus.ACTIVE || user.kind !== UserKind.HUMAN) {
        throw new NotFoundException('User not found');
      }
      await this.entitlements.assertWithinLimitInTx(
        tx,
        authz.tenantId,
        EntitlementKey.SEATS_MAX,
        await countSeats(tx, authz.tenantId),
      );

      try {
        const member = await tx.tenantMember.create({
          data: { tenantId: authz.tenantId, userId: user.id },
        });
        const assignment = await tx.memberRole.create({
          data: {
            tenantId: authz.tenantId,
            roleKey: role.key,
            scope: DbRoleScope.TENANT,
            userId: user.id,
            principalKey: user.id,
            scopeKey: authz.tenantId,
            createdByUserId: actor.userId,
          },
        });
        await this.audit.record(
          tx,
          {
            tenantId: authz.tenantId,
            actorUserId: actor.userId,
            action: AuditAction.MEMBER_ADDED,
            targetType: 'user',
            targetId: user.id,
            metadata: { roleKey: role.key },
          },
          meta,
        );
        return {
          user: { id: user.id, username: user.username, displayName: user.displayName },
          status: member.status,
          roles: [toRoleAssignmentDto(assignment)],
          joinedAt: member.createdAt.toISOString(),
        };
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException('User is already a member');
        throw error;
      }
    });
    this.events.publish({
      type: 'tenant.access_changed',
      tenantId: authz.tenantId,
      reason: 'member.added',
      correlationId: meta.requestId,
    });
    return result;
  }

  async remove(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    targetUserId: string,
    meta: RequestMeta,
  ): Promise<void> {
    const result = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await lockTenant(tx, authz.tenantId);
      const member = await tx.tenantMember.findUnique({
        where: { tenantId_userId: { tenantId: authz.tenantId, userId: targetUserId } },
        include: { roleAssignments: true },
      });
      if (!member) throw new NotFoundException();

      await assertCanDelegateAssignments(
        tx,
        this.authorization,
        actor.userId,
        authz.tenantId,
        member.roleAssignments,
      );
      const isOwner = member.roleAssignments.some(
        (a) => a.roleKey === SystemRoleKey.TENANT_OWNER && a.scope === DbRoleScope.TENANT,
      );
      if (isOwner && (await countOwners(tx, authz.tenantId)) <= 1) throw lastOwner();

      // Composite FKs cascade to team memberships and role assignments.
      await tx.tenantMember.delete({
        where: { tenantId_userId: { tenantId: authz.tenantId, userId: targetUserId } },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.MEMBER_REMOVED,
          targetType: 'user',
          targetId: targetUserId,
          metadata: { roles: member.roleAssignments.map((a) => a.roleKey) },
        },
        meta,
      );
    });
    this.events.publish({
      type: 'tenant.access_changed',
      tenantId: authz.tenantId,
      reason: 'member.removed',
      correlationId: meta.requestId,
    });
    return result;
  }
}
