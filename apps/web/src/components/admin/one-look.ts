import type { Query } from "@tanstack/react-query";

/**
 * Reads of a player's private data each write an audit row, so a look is fetched once and kept: no refetch when the
 * window regains focus or a tab is opened again in the same visit. Reloading the page is a new look, and a new row.
 */
export const ONE_LOOK = { staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false } as const;

/** The second part of those reads' query keys, after "admin". */
const LOOKS = new Set<unknown>(["decks", "deck-cards", "user-decks", "user-collection", "user-collection-items"]);

/** Everything but the looks: what a general refresh may read again without recording a look nobody took. */
export const notALook = (query: Query): boolean => !LOOKS.has(query.queryKey[1]);
