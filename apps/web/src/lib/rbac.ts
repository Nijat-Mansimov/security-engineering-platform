import type { MeDto, RoleDto } from '@/lib/api/types';

/**
 * Client-side permission hints. The backend always decides; the UI uses these
 * only to hide or disable controls a user cannot use. Workspace-level roles
 * come from `GET /users/me` (memberships); organization/repository roles are
 * not visible to every member, so unknown cases default to "show and let the
 * API answer" via `optimistic`.
 */
export function tenantRoleKeys(me: MeDto | undefined, tenantId: string | undefined): string[] {
  if (!me || !tenantId) return [];
  return me.memberships.find((m) => m.tenant.id === tenantId)?.roles ?? [];
}

export function permissionsFor(roleKeys: string[], catalogue: RoleDto[]): Set<string> {
  const byKey = new Map(catalogue.map((r) => [r.key, r]));
  const perms = new Set<string>();
  for (const key of roleKeys) {
    if (key === 'tenant.owner') perms.add('*');
    for (const p of byKey.get(key)?.permissions ?? []) perms.add(p);
  }
  return perms;
}

export interface Can {
  (permission: string): boolean;
  roles: string[];
  isOwner: boolean;
  isMember: boolean;
}

export function createCan(me: MeDto | undefined, catalogue: RoleDto[], tenantId: string | undefined): Can {
  const roles = tenantRoleKeys(me, tenantId);
  const perms = permissionsFor(roles, catalogue);
  const can = ((permission: string) => perms.has('*') || perms.has(permission)) as Can;
  can.roles = roles;
  can.isOwner = roles.includes('tenant.owner');
  can.isMember = roles.length > 0;
  return can;
}
