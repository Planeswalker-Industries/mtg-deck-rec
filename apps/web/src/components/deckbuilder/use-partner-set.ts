"use client";

import { useEffect, useState } from "react";
import type { CardId, CardSummary, OwnershipInput } from "@mtg/core/contract";
import { MAX_SEARCH_LIMIT } from "@mtg/core/schemas";
import { getApis } from "@/lib/api/client";

/** The partner search's largest page: the most one request may ask for. */
const PARTNER_PAGE_SIZE = MAX_SEARCH_LIMIT;
/**
 * A stop for the paging. The largest partner set, plain Partner, is a few dozen cards (58 in December 2026), so four
 * pages of twenty hold every set with room for new printings; a set past it shows the first eighty only.
 */
const MAX_PARTNER_PAGES = 4;

export interface PartnerSet {
  ids: ReadonlySet<CardId>;
  /** In name order, as the partner search lists them. */
  cards: readonly CardSummary[];
  /** The search has answered for this commander (a failure answers with none); false while it loads. */
  ready: boolean;
}

const NO_PARTNERS: PartnerSet = { ids: new Set(), cards: [], ready: false };

type PartnerSetState = { key: string; set: PartnerSet };

/**
 * The cards that can share the command zone with `commander`: the partner search's whole answer, read once per
 * commander and collection setting (Owned only lists owned partners). Empty while it loads, when the deck has no single
 * commander, when the commander has no partner kind, and when the search fails (the server logs the failure).
 * `ownedKey` tells a change of `ownedOnly`, an object rebuilt on every render.
 */
export function usePartnerSet(commander: CardSummary | undefined, ownedOnly: OwnershipInput | undefined, ownedKey: string): PartnerSet {
  const [state, setState] = useState<PartnerSetState | null>(null);
  const commanderId = commander?.partner !== undefined ? commander.id : undefined;
  const key = commanderId === undefined ? null : `${commanderId}|${ownedKey}`;

  useEffect(() => {
    if (commanderId === undefined || key === null) return;
    // Cleared when the commander or the collection setting changes, so an answer for the one before never lands.
    let current = true;
    void (async () => {
      const cards: CardSummary[] = [];
      for (let page = 0; page < MAX_PARTNER_PAGES; page++) {
        const r = await getApis().catalog.searchCards({
          q: "",
          commanderEligible: true,
          partnerFor: commanderId,
          limit: PARTNER_PAGE_SIZE,
          offset: page * PARTNER_PAGE_SIZE,
          ...(ownedOnly ? { ownedOnly } : {}),
        });
        if (!current) return;
        if (!r.ok) break;
        cards.push(...r.data);
        if (r.data.length < PARTNER_PAGE_SIZE) break;
      }
      setState({ key, set: { ids: new Set(cards.map((c) => c.id)), cards, ready: true } });
    })();
    return () => {
      current = false;
    };
    // Keyed on the commander and the collection setting; `ownedOnly` is read when the search goes out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return key !== null && state?.key === key ? state.set : NO_PARTNERS;
}
