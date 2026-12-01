import { useInfiniteQuery, type QueryKey } from '@tanstack/react-query';
import type { CursorPage } from '@/lib/api/types';

/** Cursor-paginated list (`?limit=&cursor=` → `{ items, nextCursor }`). */
export function useCursorList<T>(
  key: QueryKey,
  fetchPage: (cursor: string | undefined) => Promise<CursorPage<T>>,
  options: { enabled?: boolean; refetchInterval?: number | false } = {},
) {
  const query = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => fetchPage(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: options.enabled ?? true,
    refetchInterval: options.refetchInterval,
  });
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  return {
    ...query,
    items,
    loadMore: {
      hasNextPage: !!query.hasNextPage,
      isFetchingNextPage: query.isFetchingNextPage,
      fetchNextPage: () => void query.fetchNextPage(),
    },
  };
}
