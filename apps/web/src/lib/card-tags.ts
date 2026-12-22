"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { CardId, TagRef } from "@mtg/core/contract";
import { MAX_CARD_TAG_IDS } from "@mtg/core/schemas";
import { getApis } from "@/lib/api/client";

/**
 * Functional tags for the cards on screen, fetched once per card per page load and shared by the deck's Tag grouping and
 * the removal coverage. A card without tags is remembered as null, so it reads as "none" rather than "not loaded".
 */
const cache = new Map<CardId, TagRef[] | null>();
const pending = new Set<CardId>();
/** The error of the request that failed for a card, held until the card is asked for again. */
const failed = new Map<CardId, string>();
const listeners = new Set<() => void>();

/** A card's tags: undefined while not loaded, null when it has none. The same shape as `TagsOf` in the journey's coverage. */
type CardTagsLookup = (id: CardId) => TagRef[] | null | undefined;

/** A new function whenever the store changes, so a caller's memo keyed on it recomputes then and only then. */
const freshLookup = (): CardTagsLookup => (id) => cache.get(id);
let lookup = freshLookup();

function notify() {
  lookup = freshLookup();
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => lookup;

/** Asks for the cards not yet held or on their way, in batches the route accepts. A failure leaves them to ask again. */
function request(ids: readonly CardId[]) {
  const missing = [...new Set(ids)].filter((id) => !cache.has(id) && !pending.has(id));
  let retrying = false;
  for (const id of missing) if (failed.delete(id)) retrying = true;
  for (let at = 0; at < missing.length; at += MAX_CARD_TAG_IDS) {
    const batch = missing.slice(at, at + MAX_CARD_TAG_IDS);
    for (const id of batch) pending.add(id);
    void getApis()
      .catalog.cardTags({ cardIds: batch })
      .then((result) => {
        for (const id of batch) pending.delete(id);
        if (result.ok) {
          // The answer leaves out the cards with no tags.
          const found = new Map(result.data.map((row) => [row.cardId, row.tags]));
          for (const id of batch) cache.set(id, found.get(id) ?? null);
        } else {
          for (const id of batch) failed.set(id, result.error.message);
        }
        notify();
      });
  }
  if (retrying) notify();
}

/**
 * The tags for `ids`, asking for any not yet held, with the message of a failed request among them. A failed card is
 * asked for again only when a caller's ids change or another caller first asks, never because the failure arrived.
 */
export function useCardTagsRequest(ids: readonly CardId[]): { tagsOf: CardTagsLookup; error: string | null } {
  const tagsOf = useSyncExternalStore(subscribe, snapshot, snapshot);
  const key = ids.join(",");
  useEffect(() => {
    if (key) request(key.split(",").map((id) => Number(id) as CardId));
  }, [key]);
  const failedId = ids.find((id) => failed.has(id));
  return { tagsOf, error: failedId === undefined ? null : (failed.get(failedId) ?? null) };
}

/** `useCardTagsRequest` for a caller that shows nothing when the tags can't be loaded: they just stay not loaded. */
export function useCardTags(ids: readonly CardId[]): CardTagsLookup {
  return useCardTagsRequest(ids).tagsOf;
}
