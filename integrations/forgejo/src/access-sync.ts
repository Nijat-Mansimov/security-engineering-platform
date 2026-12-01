import type { SecretCipher } from '@sep/crypto';
import { MemberStatus, UserStatus, withDbContext, type PrismaClient } from '@sep/database';
import {
  effectivePermissions,
  gitAccessLevel,
  type EffectiveAssignment,
  type GitAccessLevel,
} from '@sep/shared-types';
import { ensureGitUserCredentials } from './accounts';
import type { ForgejoClient } from './client';

export interface TenantAccessModel {
  members: string[];
  teamsByUser: Map<string, Set<string>>;
  assignments: (EffectiveAssignment & { userId: string | null; principalTeamId: string | null })[];
}

/**
 * Pure: the Git access level each active member should have on a repository,
 * derived from platform RBAC with the same evaluator the API uses.
 */
export function desiredRepositoryAccess(
  model: TenantAccessModel,
  repository: { id: string; organizationId: string },
): Map<string, Exclude<GitAccessLevel, 'none'>> {
  const result = new Map<string, Exclude<GitAccessLevel, 'none'>>();
  for (const userId of model.members) {
    const teams = model.teamsByUser.get(userId) ?? new Set<string>();
    const applicable = model.assignments.filter(
      (a) => a.userId === userId || (a.principalTeamId !== null && teams.has(a.principalTeamId)),
    );
    const level = gitAccessLevel(
      effectivePermissions(applicable, {
        organizationId: repository.organizationId,
        teamId: null,
        repositoryId: repository.id,
      }),
    );
    if (level !== 'none') result.set(userId, level);
  }
  return result;
}

export interface AccessSyncResult {
  repositories: number;
  granted: number;
  revoked: number;
}

/**
 * Reconciles Forgejo collaborators with platform RBAC for one repository or
 * every repository of a tenant. Idempotent: safe to run repeatedly and
 * concurrently. Users who are deactivated or no longer members lose access.
 */
export async function syncRepositoryAccess(
  deps: { db: PrismaClient; client: ForgejoClient; cipher: SecretCipher; instanceId: string },
  tenantId: string,
  repositoryId?: string,
): Promise<AccessSyncResult> {
  const { repositories, model } = await withDbContext(deps.db, { tenantId }, async (tx) => {
    const repos = await tx.repository.findMany({
      where: {
        tenantId,
        gitInstanceId: deps.instanceId,
        ...(repositoryId ? { id: repositoryId } : {}),
      },
      select: { id: true, organizationId: true, forgejoOwner: true, forgejoName: true },
    });
    const members = await tx.tenantMember.findMany({
      where: { tenantId, status: MemberStatus.ACTIVE, user: { status: UserStatus.ACTIVE } },
      select: { userId: true },
    });
    const teamMembers = await tx.teamMember.findMany({
      where: { tenantId },
      select: { teamId: true, userId: true },
    });
    const assignments = await tx.memberRole.findMany({
      where: { tenantId },
      select: {
        scope: true,
        userId: true,
        principalTeamId: true,
        organizationId: true,
        teamId: true,
        repositoryId: true,
        role: { select: { permissions: { select: { permissionKey: true } } } },
      },
    });
    const teamsByUser = new Map<string, Set<string>>();
    for (const tm of teamMembers) {
      const set = teamsByUser.get(tm.userId) ?? new Set<string>();
      set.add(tm.teamId);
      teamsByUser.set(tm.userId, set);
    }
    return {
      repositories: repos,
      model: {
        members: members.map((m) => m.userId),
        teamsByUser,
        assignments: assignments.map((a) => ({
          scope: a.scope,
          userId: a.userId,
          principalTeamId: a.principalTeamId,
          organizationId: a.organizationId,
          teamId: a.teamId,
          repositoryId: a.repositoryId,
          permissions: a.role.permissions.map((p) => p.permissionKey),
        })),
      } satisfies TenantAccessModel,
    };
  });

  const usernames = new Map<string, string>();
  const forgejoUsername = async (userId: string) => {
    let name = usernames.get(userId);
    if (!name) {
      name = (
        await ensureGitUserCredentials(deps.db, deps.client, deps.cipher, deps.instanceId, userId)
      ).forgejoUsername;
      usernames.set(userId, name);
    }
    return name;
  };

  let granted = 0;
  let revoked = 0;
  for (const repo of repositories) {
    const desired = new Map<string, string>();
    for (const [userId, level] of desiredRepositoryAccess(model, repo)) {
      desired.set(await forgejoUsername(userId), level);
    }
    const actual = await deps.client.listCollaborators(repo.forgejoOwner, repo.forgejoName);
    for (const [login, level] of desired) {
      await deps.client.putCollaborator(
        repo.forgejoOwner,
        repo.forgejoName,
        login,
        level as 'read' | 'write' | 'admin',
      );
      granted += 1;
    }
    for (const collaborator of actual) {
      if (!desired.has(collaborator.login)) {
        await deps.client.deleteCollaborator(
          repo.forgejoOwner,
          repo.forgejoName,
          collaborator.login,
        );
        revoked += 1;
      }
    }
  }
  return { repositories: repositories.length, granted, revoked };
}
