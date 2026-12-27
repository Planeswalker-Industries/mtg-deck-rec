"use client";

import { useInfiniteQuery, useQueryClient, type InfiniteData, type QueryKey } from "@tanstack/react-query";

/** How a page says where its list ends: how many rows match in all or, where counting them takes too long, whether more follow. */
type Paged = { total: number } | { hasMore: boolean };

/**
 * An offset-paged admin list as one cached query: each "More" asks for the next page from where the loaded rows end.
 * Every list under /api/admin answers a page with its rows and where the list ends, so `rows` names where the rows are
 * and the rest is the same for reports, tickets and crawled decks. `total` is null for a list that isn't counted.
 *
 * `matches` says whether a loaded row is still in the server's list. A row edited in place out of the filter (a ticket
 * resolved in the Open view stays on screen, marked) has left the server's list, which moved up by one, so the next
 * page starts after the rows that still match, and More shows while those are fewer than the total.
 */
export function useOffsetPages<Page extends Paged, Row>(
  queryKey: QueryKey,
  fetchPage: (offset: number) => Promise<Page>,
  rows: (page: Page) => Row[],
  matches?: (row: Row) => boolean,
) {
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => fetchPage(pageParam),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + (matches ? rows(page).filter(matches).length : rows(page).length), 0);
      return ("hasMore" in last ? last.hasMore : loaded < last.total) ? loaded : undefined;
    },
  });
  const pages = query.data?.pages;
  const last = pages?.at(-1);
  return {
    query,
    rows: pages ? pages.flatMap(rows) : null,
    total: last && "total" in last ? last.total : null,
    first: pages?.[0] ?? null,
  };
}

/**
 * Changes loaded rows in place, without a reload: a resolved report stays where it was, marked, so a slip can be
 * undone where it happened. `total` adjusts the count beside the filter.
 */
export function useEditPages<Page extends { total: number }>(queryKey: QueryKey) {
  const queryClient = useQueryClient();
  return (edit: (page: Page) => Page) =>
    queryClient.setQueryData<InfiniteData<Page>>(queryKey, (data) => (data ? { ...data, pages: data.pages.map(edit) } : data));
}
