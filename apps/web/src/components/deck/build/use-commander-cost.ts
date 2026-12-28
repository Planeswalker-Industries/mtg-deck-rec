"use client";

import { useEffect, useState } from "react";
import type { CardSummary, OwnershipInput } from "@mtg/core/contract";
import type { BuildRequest } from "@mtg/core/journey";
import { capBlocksSpend } from "@mtg/core/scoring";
import { getApis } from "@/lib/api/client";
import { ANY_DEFAULT_BUDGET } from "@/lib/budget-prefs";
import { commanderShortName } from "@/lib/cards";
import { usePricedCards, useRequestStore } from "@/lib/shown-prices";
import { buildContextOf } from "./use-deck-build";

/** Wait this long after the last change before asking Build: an amount is typed a digit at a time. */
const CHECK_DELAY_MS = 600;

/** The commanders a build would buy, when they cost more of the limit than it can bear. */
export interface CommanderCost {
  /** Their short names. */
  names: string;
  count: number;
  priceUsd: number;
  /** They are over the limit on their own; else they leave too little of it for a whole deck. */
  alone: boolean;
  /** A limit Build fills the whole deck at; null while that is being found, and when none was. */
  raiseToUsd: number | null;
}

interface CostCheck {
  /** The commanders the build would pay for: all of them from any card, those not owned from a collection. */
  bought: readonly CardSummary[];
  request: BuildRequest;
  ownership: OwnershipInput | null;
}

const NOTHING_BOUGHT: readonly CardSummary[] = [];

/**
 * Whether the commanders to buy leave the spend limit short of a whole deck, asked of Build itself before it is pressed.
 * Only Build knows: what the other cards cost at least depends on the commander's pool. A price over the limit is said
 * at once; under it, Build is asked, and the commander is blamed only when adding its price to the limit fills the deck.
 * The limit offered is their own on top of the commander, else on top of any card's usual deck budget, and only once
 * Build has filled a deck at it. Nothing is recorded or shown from these builds.
 */
export function useCommanderCost(check: CostCheck | null): CommanderCost | null {
  const store = useRequestStore();
  const { priceOf, ready } = usePricedCards(check?.bought ?? NOTHING_BOUGHT);
  const priceUsd = check?.bought.reduce((sum, card) => sum + (priceOf(card).price?.usd ?? 0), 0) ?? 0;
  const spendUsd = check?.request.budget?.spendUsd;
  // An unpriced commander takes nothing from the limit, and a $0 cap says its own error.
  const asked = check !== null && ready && spendUsd !== undefined && priceUsd > 0 && !capBlocksSpend(check.request.budget) ? check : null;
  const key = asked
    ? [
        asked.request.commanders.map((c) => c.id).join(),
        asked.bought.map((c) => c.id).join(),
        asked.request.bracket,
        asked.request.competitive,
        asked.request.budget?.cardCapUsd,
        spendUsd,
        asked.ownership?.kind,
        store,
      ].join("|")
    : null;
  const [found, setFound] = useState<{ key: string; raiseToUsd: number | null } | null>(null);

  useEffect(() => {
    if (!asked || key === null || spendUsd === undefined) return;
    let live = true;
    /** Whether Build fills the whole deck at this limit; null when it couldn't say. */
    const fills = async (limitUsd: number) => {
      const request = { ...asked.request, budget: { ...asked.request.budget, spendUsd: limitUsd } };
      const r = await getApis().recs.build({ context: buildContextOf(request, asked.ownership, store), fill: "none" });
      return r.ok ? r.data.feasibility.open === 0 : null;
    };
    const timer = window.setTimeout(() => {
      void (async () => {
        if (priceUsd <= spendUsd && (await fills(spendUsd)) !== false) return;
        let raiseToUsd: number | null = null;
        for (const usual of [spendUsd, ANY_DEFAULT_BUDGET.spendUsd ?? 0]) {
          const limitUsd = Math.ceil(priceUsd + usual);
          if (!live) return;
          if (limitUsd > spendUsd && (await fills(limitUsd))) {
            raiseToUsd = limitUsd;
            break;
          }
        }
        if (live) setFound({ key, raiseToUsd });
      })();
    }, CHECK_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // `key` holds everything the builds are asked with; `asked` is a new object every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!asked || spendUsd === undefined) return null;
  const alone = priceUsd > spendUsd;
  const raiseToUsd = found?.key === key ? found.raiseToUsd : null;
  // Short of a whole deck with no sum that fills it is not the commander's doing: nothing is said about it.
  if (!alone && raiseToUsd === null) return null;
  return { names: commanderShortName(asked.bought), count: asked.bought.length, priceUsd, alone, raiseToUsd };
}
