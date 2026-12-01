import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  MemberStatus,
  RepositoryVisibility,
  TenantStatus,
  type DbTransaction,
} from '@sep/database';
import type { Permission } from '@sep/shared-types';
import type { AuthorizationContext } from '../../common/auth/principal';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { effectivePermissions, type EffectiveAssignment } from './permission-evaluator';

export interface ResourceRef {
  tenantId: string;
  organizationId?: string | null;
  teamId?: string | null;
  repositoryId?: string | null;
}

/** What any authenticated user may do on a PUBLIC repository they are not a member of. */
const PUBLIC_REPOSITORY_PERMISSIONS = ['repository.read', 'pull_request.create'] as const;

export type AuthorizationDecision =
  { outcome: 'not_found' } | { outcome: 'resolved'; context: AuthorizationContext };

/**
 * Resolves a user's effective permissions on a tenant resource. Non-members and
 * resources outside the tenant yield `not_found` (callers answer 404, never
 * revealing whether a foreign tenant/resource exists).
 */
@Injectable()
export class AuthorizationService {
  constructor(private readonly db: DatabaseService) {}

  resolve(userId: string, resource: ResourceRef): Promise<AuthorizationDecision> {
    return this.db.tenant(resource.tenantId, userId, (tx) =>
      this.resolveInTx(tx, userId, resource),
    );
  }

  async resolveInTx(
    tx: DbTransaction,
    userId: string,
    resource: ResourceRef,
  ): Promise<AuthorizationDecision> {
    const member = await tx.tenantMember.findUnique({
      where: { tenantId_userId: { tenantId: resource.tenantId, userId } },
      select: { status: true, tenant: { select: { status: true } } },
    });
    const isActiveMember =
      !!member &&
      member.status === MemberStatus.ACTIVE &&
      member.tenant.status === TenantStatus.ACTIVE;

    let organizationId = resource.organizationId ?? null;
    const teamId = resource.teamId ?? null;
    const repositoryId = resource.repositoryId ?? null;

    if (repositoryId) {
      const repository = await tx.repository.findUnique({
        where: { tenantId_id: { tenantId: resource.tenantId, id: repositoryId } },
        select: { organizationId: true, visibility: true },
      });
      if (!repository || (organizationId && repository.organizationId !== organizationId)) {
        return { outcome: 'not_found' };
      }
      organizationId = repository.organizationId;
      if (!isActiveMember) {
        if (repository.visibility !== RepositoryVisibility.PUBLIC) return { outcome: 'not_found' };
        return {
          outcome: 'resolved',
          context: {
            tenantId: resource.tenantId,
            organizationId,
            teamId: null,
            repositoryId,
            permissions: new Set(PUBLIC_REPOSITORY_PERMISSIONS),
          },
        };
      }
    }
    if (!isActiveMember) return { outcome: 'not_found' };

    if (teamId) {
      const team = await tx.team.findUnique({
        where: { tenantId_id: { tenantId: resource.tenantId, id: teamId } },
        select: { organizationId: true },
      });
      if (!team || (organizationId && team.organizationId !== organizationId)) {
        return { outcome: 'not_found' };
      }
      organizationId = team.organizationId;
    } else if (organizationId && !repositoryId) {
      const organization = await tx.organization.findUnique({
        where: { tenantId_id: { tenantId: resource.tenantId, id: organizationId } },
        select: { id: true },
      });
      if (!organization) return { outcome: 'not_found' };
    }

    const teamIds = (
      await tx.teamMember.findMany({
        where: { tenantId: resource.tenantId, userId },
        select: { teamId: true },
      })
    ).map((row) => row.teamId);

    const assignments = await tx.memberRole.findMany({
      where: {
        tenantId: resource.tenantId,
        OR: [{ userId }, ...(teamIds.length ? [{ principalTeamId: { in: teamIds } }] : [])],
      },
      select: {
        scope: true,
        organizationId: true,
        teamId: true,
        repositoryId: true,
        role: { select: { permissions: { select: { permissionKey: true } } } },
      },
    });

    const effective: EffectiveAssignment[] = assignments.map((a) => ({
      scope: a.scope,
      organizationId: a.organizationId,
      teamId: a.teamId,
      repositoryId: a.repositoryId,
      permissions: a.role.permissions.map((p) => p.permissionKey),
    }));

    return {
      outcome: 'resolved',
      context: {
        tenantId: resource.tenantId,
        organizationId,
        teamId,
        repositoryId,
        permissions: effectivePermissions(effective, { organizationId, teamId, repositoryId }),
      },
    };
  }

  /** Throws 404 (not a member / foreign resource) or 403 (missing permission). */
  async assertInTx(
    tx: DbTransaction,
    userId: string,
    resource: ResourceRef,
    permission: Permission,
  ): Promise<AuthorizationContext> {
    const decision = await this.resolveInTx(tx, userId, resource);
    if (decision.outcome === 'not_found') throw new NotFoundException();
    if (!decision.context.permissions.has(permission)) throw new ForbiddenException();
    return decision.context;
  }

  /**
   * Repositories of a tenant the user may read: evaluated per repository with
   * the same rules as single-resource checks. Non-members get PUBLIC ones only.
   */
  async readableRepositoryIds(userId: string, tenantId: string): Promise<string[]> {
    return this.db.tenant(tenantId, userId, async (tx) => {
      const repositories = await tx.repository.findMany({
        where: { tenantId },
        select: { id: true, organizationId: true, visibility: true },
      });
      const member = await tx.tenantMember.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
        select: { status: true, tenant: { select: { status: true } } },
      });
      if (
        !member ||
        member.status !== MemberStatus.ACTIVE ||
        member.tenant.status !== TenantStatus.ACTIVE
      ) {
        return repositories
          .filter((r) => r.visibility === RepositoryVisibility.PUBLIC)
          .map((r) => r.id);
      }
      const teamIds = (
        await tx.teamMember.findMany({ where: { tenantId, userId }, select: { teamId: true } })
      ).map((t) => t.teamId);
      const assignments = (
        await tx.memberRole.findMany({
          where: {
            tenantId,
            OR: [{ userId }, ...(teamIds.length ? [{ principalTeamId: { in: teamIds } }] : [])],
          },
          select: {
            scope: true,
            organizationId: true,
            teamId: true,
            repositoryId: true,
            role: { select: { permissions: { select: { permissionKey: true } } } },
          },
        })
      ).map((a) => ({
        scope: a.scope,
        organizationId: a.organizationId,
        teamId: a.teamId,
        repositoryId: a.repositoryId,
        permissions: a.role.permissions.map((p) => p.permissionKey),
      }));
      return repositories
        .filter(
          (r) =>
            r.visibility === RepositoryVisibility.PUBLIC ||
            effectivePermissions(assignments, {
              organizationId: r.organizationId,
              teamId: null,
              repositoryId: r.id,
            }).has('repository.read'),
        )
        .map((r) => r.id);
    });
  }
}
