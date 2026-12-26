"use client";

import { useMemo, useState } from "react";
import type { Bracket, CardId, CardSummary, ComboRef, DeckAnalysis, StatChoices } from "@mtg/core/contract";
import { countableCopies, tallyCache, targetsAtBracket, toTallyCard, type DeckStatsReport, type TallyEntry } from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";

const NO_ADDS: ReadonlyMap<CardId, readonly ComboRef[]> = new Map();

/**
 * Deck stats for the deck on screen. The tally is counted in full once per analysis and then moved only by the cards
 * that changed (`tallyCache`); a card's roles come from its suggestion or, for the deck's own cards, the analysis.
 * `start`, the deck the round started from, draws the round-start ticks; without it there are none.
 */
export function useDeckStats({
  analysis,
  entries,
  bracket,
  competitive,
  overBracketAdds = NO_ADDS,
  start,
  choices,
}: {
  /** The player's choices for the lines: an ignored line is graded as ever and left out of the score. */
  choices?: StatChoices | undefined;
  analysis: DeckAnalysis | null;
  /** The deck as it stands, commanders included or not: commanders are taken from the analysis. */
  entries: readonly DeckEntry[];
  bracket: Bracket | null;
  /** Bracket 5's Tournament (cEDH) switch: only tournament play is ever under 5. */
  competitive?: boolean | undefined;
  overBracketAdds?: ReadonlyMap<CardId, readonly ComboRef[]>;
  /** The deck the round started from, commanders included or not; keep one array per round, as for `entries`. */
  start?: readonly DeckEntry[] | undefined;
}): DeckStatsReport | null {
  // A stable object whose method is called during the memo; it keeps the tally between renders.
  const [cache] = useState(tallyCache);
  return useMemo(
    () =>
      !analysis || bracket === null
        ? null
        : deckStatsReport(cache, { analysis, entries, bracket, competitive, overBracketAdds, start, choices }),
    [cache, analysis, entries, bracket, competitive, overBracketAdds, start, choices],
  );
}

/** `useDeckStats` outside a render: the report for one analyzed deck, on a `tallyCache` of the caller's. */
export function deckStatsReport(
  cache: ReturnType<typeof tallyCache>,
  {
    analysis,
    entries,
    bracket,
    competitive,
    overBracketAdds = NO_ADDS,
    start,
    choices,
  }: {
    analysis: DeckAnalysis;
    entries: readonly DeckEntry[];
    bracket: Bracket;
    competitive?: boolean | undefined;
    overBracketAdds?: ReadonlyMap<CardId, readonly ComboRef[]>;
    start?: readonly DeckEntry[] | undefined;
    choices?: StatChoices | undefined;
  },
): DeckStatsReport | null {
  if (!analysis.statTargets) return null;
  // The asked bracket's group (T143): changing the bracket moves the targets with no new request.
  const targets = targetsAtBracket(analysis.statTargets, bracket, competitive);
  const rolesOf = (card: CardSummary) => card.roles ?? analysis.cardRoles[card.id] ?? [];
  const commanderIds = new Set<CardId>(analysis.deck.commanders);
  const tallied = (list: readonly DeckEntry[]): TallyEntry[] =>
    list.filter((e) => !commanderIds.has(e.card.id)).map((e) => ({ card: toTallyCard(e.card, rolesOf(e.card)), quantity: e.quantity }));
  const commanders = analysis.commanderKey.commanders.map((c) => toTallyCard(c, rolesOf(c)));
  return cache.report(
    analysis,
    tallied(entries),
    commanders,
    targets,
    { chosen: bracket, competitive, signals: analysis.bracketSignals, combos: analysis.combos, overBracketAdds },
    start && tallied(start),
    choices,
    // A card that can't be in the deck counts toward no line and no bracket.
    countableCopies(analysis.issues),
  );
}
