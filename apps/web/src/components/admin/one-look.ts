/**
 * Reads of a player's private data each write an audit row, so a look is fetched once and kept: no refetch when the
 * window regains focus or a tab is opened again in the same visit. Reloading the page is a new look, and a new row.
 */
export const ONE_LOOK = { staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false } as const;
