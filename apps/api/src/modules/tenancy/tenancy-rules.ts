import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DbRoleScope, MemberStatus, type DbTransaction } from '@sep/database';
import { ErrorCode, SystemRoleKey } from '@sep/shared-types';
import { AuthorizationService } from '../authorization/authorization.service';
import { canDelegate } from '../authorization/permission-evaluator';

export const notAllowed = (message: string) =>
  new BadRequestException({ code: ErrorCode.OPERATION_NOT_ALLOWED, message });

export const unprocessable = (message: string) =>
  new UnprocessableEntityException({ code: ErrorCode.UNPROCESSABLE, message });

export const lastOwner = () =>
  new ConflictException({
    code: ErrorCode.LAST_OWNER,
    message: 'A workspace must keep at least one owner',
  });

export async function rolePermissions(tx: DbTransaction, roleKey: string) {
  const role = await tx.role.findUnique({
    where: { key: roleKey },
    select: { key: true, scope: true, permissions: { select: { permissionKey: true } } },
  });
  return role
    ? {
        key: role.key,
        scope: role.scope,
        permissions: role.permissions.map((p) => p.permissionKey),
      }
    : null;
}

/**
 * Serialises owner-affecting operations within one tenant. Must be the first
 * statement of the transaction: without it, two owners removing each other
 * under READ COMMITTED could both observe "2 owners" and leave the tenant
 * ownerless.
 */
export async function lockTenant(tx: DbTransaction, tenantId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR UPDATE`;
}

/** Number of active members holding tenant.owner directly (owners are always users). */
export function countOwners(tx: DbTransaction, tenantId: string): Promise<number> {
  return tx.memberRole.count({
    where: {
      tenantId,
      roleKey: SystemRoleKey.TENANT_OWNER,
      scope: DbRoleScope.TENANT,
      userId: { not: null },
      member: { status: MemberStatus.ACTIVE },
    },
  });
}

/**
 * Anti-escalation check for revoking/removing existing assignments: the actor
 * must hold every permission of each assignment's role at that assignment's
 * scope.
 */
export async function assertCanDelegateAssignments(
  tx: DbTransaction,
  authorization: AuthorizationService,
  actorUserId: string,
  tenantId: string,
  assignments: ReadonlyArray<{
    roleKey: string;
    organizationId: string | null;
    teamId: string | null;
    repositoryId: string | null;
  }>,
): Promise<void> {
  for (const assignment of assignments) {
    const decision = await authorization.resolveInTx(tx, actorUserId, {
      tenantId,
      organizationId: assignment.organizationId,
      teamId: assignment.teamId,
      repositoryId: assignment.repositoryId,
    });
    const role = await rolePermissions(tx, assignment.roleKey);
    // The actor may have lost membership since the guard ran (concurrent change).
    if (decision.outcome !== 'resolved') throw new NotFoundException();
    if (!role || !canDelegate(decision.context.permissions, role.permissions)) {
      throw new ForbiddenException();
    }
  }
}
