import { QueryClient } from '@tanstack/react-query';
import { isApiError } from '@/lib/api/client';

/** Client errors (4xx) are final; network and 5xx errors are retried twice. */
export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: (count, error) => {
          if (isApiError(error) && error.status >= 400 && error.status < 500) return false;
          return count < 2;
        },
      },
      mutations: { retry: false },
    },
  });
}

/** Polls every `ms` while `active` (e.g. a conversion or deployment is not final). */
export const pollWhile = (active: boolean, ms = 2000) => (active ? ms : false);
