"use client";

import { useMemo, useState } from "react";
import type { CardId, ResolvedLine, TagRef } from "@mtg/core/contract";
import { groupDeck, type DeckEntry, type DeckGroup, type DeckGrouping } from "@mtg/core/scoring";
import { useCardTagsRequest } from "@/lib/card-tags";

/** Tags are far finer-grained than card types, so the list needs a ceiling; see groupDeck. */
const MAX_TAG_GROUPS = 12;
/** What the other groupings ask the tag cache for. */
const NO_CARDS: readonly CardId[] = [];

export interface DeckGroups {
  grouping: DeckGrouping;
  setGrouping: (grouping: DeckGrouping) => void;
  groups: DeckGroup[];
  loadingTags: boolean;
  tagsError: string | null;
}

/**
 * Groups the deck by card type, Scryfall keyword or functional tag.
 *
 * This sits above the panel that draws the groups because the workspace's section nav lists the same groups from the
 * sidebar: both need the grouping choice and its result, and neither owns the other.
 *
 * Tags are fetched only when that grouping is chosen: most visits never ask for them, and a Commander deck is a
 * hundred cards. They come from the page's shared cache (`card-tags.ts`), so a new deck asks only for the cards it
 * adds, and a failed request is asked for again the next time the deck or grouping changes. Type and keyword need no
 * request at all, because both ride on the cards the tool already holds.
 */
export function useDeckGroups(lines: ResolvedLine[]): DeckGroups {
  const [grouping, setGrouping] = useState<DeckGrouping>("type");

  const entries: DeckEntry[] = useMemo(
    () =>
      lines.flatMap(({ line, resolution }) =>
        resolution.status === "resolved" && line.section === "main" ? [{ card: resolution.card, quantity: line.quantity }] : [],
      ),
    [lines],
  );
  const tagged = useMemo(() => (grouping === "tag" ? [...new Set(entries.map((e) => e.card.id))] : NO_CARDS), [grouping, entries]);
  const { tagsOf, error: tagsError } = useCardTagsRequest(tagged);

  const groups = useMemo(() => {
    const tags = new Map<number, TagRef[]>();
    for (const id of tagged) {
      const held = tagsOf(id);
      if (held) tags.set(id, held);
    }
    return groupDeck(entries, grouping, tags, { maxGroups: grouping === "type" ? undefined : MAX_TAG_GROUPS });
  }, [entries, grouping, tagged, tagsOf]);

  const loadingTags = tagsError === null && tagged.some((id) => tagsOf(id) === undefined);
  return { grouping, setGrouping, groups, loadingTags, tagsError };
}
