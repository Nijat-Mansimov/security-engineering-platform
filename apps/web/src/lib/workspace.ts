import { useQuery } from '@tanstack/react-query';
import { useOutletContext, useParams } from 'react-router';
import { useAuth } from '@/lib/auth/AuthProvider';
import { createCan, type Can } from '@/lib/rbac';
import type { OrganizationDto, TenantDto } from '@/lib/api/types';

export interface WorkspaceContext {
  tenant: TenantDto;
  organization: OrganizationDto;
  can: Can;
  /** `/tenants/{t}/organizations/{o}` prefix helpers for API calls. */
  t: string;
  o: string;
}

/**
 * Resolves the `/:owner` URL segment (organization slug = URL namespace) to the
 * workspace (tenant) and organization the signed-in user belongs to.
 */
export function useWorkspace(ownerOverride?: string) {
  const params = useParams();
  const owner = ownerOverride ?? params.owner ?? '';
  const { api, me, roles } = useAuth();

  const query = useQuery({
    queryKey: ['workspace', owner, me?.id],
    enabled: !!me && !!owner,
    staleTime: 60_000,
    queryFn: async (): Promise<Omit<WorkspaceContext, 'can'> | null> => {
      const memberships = me?.memberships ?? [];
      const direct = memberships.find((m) => m.tenant.slug === owner);
      const candidates = direct ? [direct] : memberships;
      for (const m of candidates) {
        const orgs = await api.listOrganizations(m.tenant.id, { limit: 100 });
        const org = orgs.items.find((o) => o.slug === owner) ?? (direct ? orgs.items[0] : undefined);
        if (org) return { tenant: m.tenant, organization: org, t: m.tenant.id, o: org.id };
      }
      return null;
    },
  });

  const data = query.data
    ? { ...query.data, can: createCan(me, roles, query.data.tenant.id) }
    : (query.data as null | undefined);
  return { ...query, owner, workspace: data };
}

/** Workspaces of the signed-in user (from memberships), personal first. */
export function useMyWorkspaces() {
  const { me } = useAuth();
  const items = [...(me?.memberships ?? [])].sort((a, b) =>
    a.tenant.kind === 'INDIVIDUAL'
      ? -1
      : b.tenant.kind === 'INDIVIDUAL'
        ? 1
        : a.tenant.name.localeCompare(b.tenant.name),
  );
  return items;
}

/** Workspace context inside the `/:owner` layout. */
export const useWs = () => useOutletContext<WorkspaceContext>();
