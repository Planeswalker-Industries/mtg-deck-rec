"use client";

import { useMemo } from "react";
import type { CardId, DeckAnalysis } from "@mtg/core/contract";
import { coverageChanges, problemChange, statChanges, type DeckStatsReport } from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";
import { useCardTags } from "@/lib/card-tags";
import { commanderShortName } from "@/lib/cards";
import { useSweepers } from "@/lib/sweepers";
import type { StatPreview } from "../deck-stats/stat-preview";
import type { DeckImpactProps } from "./deck-impact";

/** Deck impact's data for the pair on screen (Swap, a correction), for the side sheet and the phone's bar. */
export type SwapImpact = Omit<DeckImpactProps, "onAllStats" | "inSheet">;

/**
 * What swapping the pair on screen would change: Deck stats now against the preview Deck stats already makes of the
 * pair (`reportWithMoves`, on a copy), with the removal coverage beside it. Null with no pair on screen, so nothing of
 * an earlier pair is left standing. It only reads.
 */
export function useSwapImpact({
  analysis,
  entries,
  report,
  after,
  preview,
  hasCollection,
}: {
  analysis: DeckAnalysis | null;
  /** The deck as it stands, commanders included. */
  entries: readonly DeckEntry[];
  report: DeckStatsReport | null;
  /** The report with the preview made; null without stat targets. */
  after: DeckStatsReport | null;
  preview: StatPreview | null;
  hasCollection: boolean;
}): SwapImpact | null {
  const pair = preview?.pair;
  const target = preview?.remove ?? null;
  const incoming = preview?.add ?? null;
  const shown = analysis && pair && target && incoming ? { analysis, pair, target, incoming } : null;
  /** The cards Removal's own count takes: the main deck, so no commander. */
  const main = useMemo(() => {
    const commanders = new Set<CardId>(analysis?.deck.commanders);
    return entries.filter((e) => !commanders.has(e.card.id)).map((e) => ({ cardId: e.card.id, quantity: e.quantity }));
  }, [analysis, entries]);
  const tagsOf = useCardTags(
    shown ? [...shown.analysis.deck.commanders, ...main.map((e) => e.cardId), shown.target.id, shown.incoming.id] : [],
  );
  // The deck's sweepers and the pair's, commanders among `entries`: their text says which kind each is.
  const sweeperOf = useSweepers(shown ? [...entries.map((e) => e.card), shown.target, shown.incoming] : [], tagsOf);
  if (!shown) return null;
  const { correction } = shown.pair;
  return {
    before: report,
    after,
    changes: report && after ? statChanges(report, after) : [],
    coverage: coverageChanges(main, shown.analysis.deck.commanders, shown.target.id, shown.incoming.id, tagsOf, sweeperOf),
    problem: correction && report && after ? problemChange(correction, report, after) : null,
    otherAreas: correction?.otherAreas ?? 0,
    target: shown.target,
    incoming: shown.incoming,
    owned: shown.pair.owned,
    heldElsewhere: shown.pair.heldElsewhere,
    popularity: shown.pair.popularity,
    commanderName: commanderShortName(shown.analysis.commanderKey.commanders) || null,
    hasCollection,
  };
}
