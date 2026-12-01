import type { RoleScope } from './rbac';

export interface EffectiveAssignment {
  scope: RoleScope;
  organizationId: string | null;
  teamId: string | null;
  repositoryId: string | null;
  permissions: readonly string[];
}

export interface ResourceScope {
  organizationId: string | null;
  teamId: string | null;
  repositoryId?: string | null;
}

/**
 * Union of the permissions of every assignment that applies to the resource.
 * Inheritance flows downwards only:
 *   TENANT       -> every resource in the tenant
 *   ORGANIZATION -> that organization, its teams and repositories
 *   TEAM         -> that team
 *   REPOSITORY   -> that repository
 * Callers resolve `organizationId` for team and repository resources.
 */
export function effectivePermissions(
  assignments: readonly EffectiveAssignment[],
  resource: ResourceScope,
): Set<string> {
  const repositoryId = resource.repositoryId ?? null;
  const granted = new Set<string>();
  for (const a of assignments) {
    const applies =
      a.scope === 'TENANT' ||
      (a.scope === 'ORGANIZATION' &&
        resource.organizationId !== null &&
        a.organizationId === resource.organizationId) ||
      (a.scope === 'TEAM' && resource.teamId !== null && a.teamId === resource.teamId) ||
      (a.scope === 'REPOSITORY' && repositoryId !== null && a.repositoryId === repositoryId);
    if (applies) for (const permission of a.permissions) granted.add(permission);
  }
  return granted;
}

/**
 * Anti-escalation rule: a principal may grant or revoke a role only if they
 * already hold every permission of that role at the target scope.
 */
export function canDelegate(
  actorPermissions: ReadonlySet<string>,
  rolePermissions: readonly string[],
): boolean {
  return rolePermissions.every((permission) => actorPermissions.has(permission));
}

export type GitAccessLevel = 'admin' | 'write' | 'read' | 'none';

/** Maps platform repository permissions to the Git hosting access level. */
export function gitAccessLevel(permissions: ReadonlySet<string>): GitAccessLevel {
  if (permissions.has('repository.admin')) return 'admin';
  if (permissions.has('repository.write')) return 'write';
  if (permissions.has('repository.read')) return 'read';
  return 'none';
}
