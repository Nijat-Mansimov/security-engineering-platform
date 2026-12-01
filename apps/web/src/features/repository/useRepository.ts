import { useQuery } from '@tanstack/react-query';
import { useOutletContext } from 'react-router';
import { isStatus } from '@/lib/api/client';
import type { RepositoryDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { createCan, type Can } from '@/lib/rbac';

export interface RepositoryContext {
  repository: RepositoryDto | undefined;
  /** tenant id and repository id for API calls */
  t: string;
  r: string;
  can: Can;
  canWrite: boolean;
  canAdmin: boolean;
  isPending: boolean;
  error: unknown;
  notFound: boolean;
}

export function useRepository(owner: string, name: string): RepositoryContext {
  const { api, me, roles } = useAuth();
  const query = useQuery({
    queryKey: ['repository', owner, name],
    queryFn: () => api.getRepositoryByPath(owner, name),
    enabled: !!owner && !!name,
  });
  const repository = query.data;
  const can = createCan(me, roles, repository?.tenantId);
  return {
    repository,
    t: repository?.tenantId ?? '',
    r: repository?.id ?? '',
    can,
    // Repository-scoped roles are not visible client-side: members see write
    // controls and the API decides (403 is handled in place).
    canWrite: can.isMember,
    canAdmin: can('repository.admin') || can('tenant.admin') || can.isOwner,
    isPending: query.isPending,
    error: query.error,
    notFound: isStatus(query.error, 404),
  };
}

/** Repository context inside the repository layout. */
export const useRepo = () => useOutletContext<RepositoryContext & { repository: RepositoryDto }>();
