import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth/AuthProvider';

/** Platform operators only: the console exists when GET /platform/plans succeeds. */
export function usePlatformAccess() {
  const { api, status } = useAuth();
  return useQuery({
    queryKey: ['platform-access'],
    queryFn: () => api.listPlatformPlans(),
    enabled: status === 'authenticated',
    retry: false,
    staleTime: 5 * 60_000,
  });
}
