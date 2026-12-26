"use client";

import { useEffect, useMemo, useState } from "react";
import type { Bracket, BuildResult, CardId, DeckAnalysis } from "@mtg/core/contract";
import type { DeckEntry } from "@mtg/core/scoring";
import { getApis } from "@/lib/api/client";
import { useDeckStats } from "../deck-stats/use-deck-stats";
import { buildCards, buildEntries } from "./use-deck-build";

/** A failed analysis's lift cards: one array for good, so the power offer's effect doesn't rerun on every render. */
const NO_LIFTS: CardId[] = [];

/**
 * Deck stats for a built deck: the decklist is read like a pasted one, so the build page grades it with the analysis,
 * targets and tally Add will use after Continue. Null until the analysis is in, or when it fails.
 */
export function useBuildStats(result: BuildResult | null, decklist: string | null, bracket: Bracket, competitive?: boolean) {
  const [analysed, setAnalysed] = useState<{ text: string; analysis: DeckAnalysis | null } | null>(null);
  useEffect(() => {
    if (decklist === null) return;
    let live = true;
    void getApis()
      .actions.parseDeck({ text: decklist })
      .then((r) => {
        if (live) setAnalysed({ text: decklist, analysis: r.ok ? r.data.analysis : null });
      });
    return () => {
      live = false;
    };
  }, [decklist]);
  const analysis = analysed?.text === decklist ? analysed.analysis : null;
  const entries = useMemo((): DeckEntry[] => {
    if (!result) return [];
    const cards = buildCards(result);
    return [
      ...result.commanderKey.commanders.map((card) => ({ card, quantity: 1 })),
      ...buildEntries(result).flatMap((e) => {
        const card = cards.get(e.cardId);
        return card ? [{ card, quantity: e.quantity }] : [];
      }),
    ];
  }, [result]);
  const stats = useDeckStats({ analysis, entries, bracket, competitive });
  // The analysis's lift cards: undefined while it runs, none when it failed, so a power offer can go ahead without them.
  const liftIds = analysed?.text === decklist ? (analysed.analysis?.bracketSignals.liftIds ?? NO_LIFTS) : undefined;
  // The bracket limits the analysis read, for the Sub Bracket alert's reasons; null until it is in.
  const bracketLimits = analysis?.statTargets?.bracketLimits ?? null;
  // What the optional upgrades read of the built deck: undefined while the analysis runs, null when it failed.
  const deck = analysed?.text === decklist ? analysed.analysis : undefined;
  return { stats, liftIds, bracketLimits, analysis: deck };
}
