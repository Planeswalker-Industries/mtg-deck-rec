"use client";

import { useMemo } from "react";
import type { CardId, CardSummary, DeckAnalysis, DeckIssueCode } from "@mtg/core/contract";
import {
  countableCopies,
  coverageCounts,
  deckLegalityProblems,
  lineCounter,
  reviewIssues,
  reviewVerdict,
  toTallyCard,
  type DeckStatsReport,
} from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";
import { useCardTags } from "@/lib/card-tags";
import { useSweepers } from "@/lib/sweepers";
import type { CardsFor } from "../review/fundamentals";
import type { DeckJourney } from "./use-deck-journey";

/**
 * The issues that mean a card may not be in this deck. The commander problems that replace the round with a commander
 * pick (`needsCommanderPick`) never reach Review.
 */
const NOT_ALLOWED: ReadonlySet<DeckIssueCode> = new Set([
  "NOT_LEGAL",
  "OUTSIDE_COLOR_IDENTITY",
  "COMPANION_CONDITION",
  "INVALID_COMPANION",
]);

/** Which of a deck's main cards each stat line counts, by the rules the tally counts them with (`applyCard`). */
function cardsByLine(
  report: DeckStatsReport,
  main: readonly DeckEntry[],
  rolesOf: (card: CardSummary) => readonly string[],
): Map<string, DeckEntry[]> {
  const counts = lineCounter(report.mana);
  const tallied = main.map((entry) => ({ entry, card: toTallyCard(entry.card, rolesOf(entry.card)) }));
  return new Map(report.stats.map((line) => [line.key, tallied.filter((t) => counts(t.card, line)).map((t) => t.entry)]));
}

/**
 * What Review's overview shows of the deck as it stands: the verdict and issues, each line's cards, the cards that may
 * not be in it and the removal coverage. All of it comes from the analysis and Deck stats, so it waits for nothing Fix
 * loads; Fix's pool only adds to the illegal cards it already knows of.
 */
export function useReviewOverview({
  journey,
  analysis,
  report,
  poolIllegalIds,
}: {
  journey: DeckJourney;
  analysis: DeckAnalysis;
  report: DeckStatsReport | null;
  /** The Fix pool's `illegalIds`, once it is in. */
  poolIllegalIds: readonly CardId[] | null;
}) {
  const { after, companion } = journey;
  /** The cards the lines count: the deck without its commanders. */
  const main = useMemo(() => {
    const commanders = new Set<CardId>(analysis.deck.commanders);
    return after.filter((e) => !commanders.has(e.card.id));
  }, [analysis, after]);

  /** `main` without the copies that can't be in the deck: what the lines and the removal coverage count. */
  const counted = useMemo(() => {
    const allowed = countableCopies(analysis.issues);
    return main.flatMap((e) => {
      const quantity = Math.min(e.quantity, allowed.get(e.card.id) ?? e.quantity);
      return quantity > 0 ? [{ card: e.card, quantity }] : [];
    });
  }, [analysis, main]);

  const cardsFor: CardsFor = useMemo(() => {
    const rolesOf = (card: CardSummary) => card.roles ?? analysis.cardRoles[card.id] ?? [];
    const byLine = report ? cardsByLine(report, counted, rolesOf) : new Map<string, DeckEntry[]>();
    return (line) => byLine.get(line.key) ?? [];
  }, [report, counted, analysis]);

  /**
   * The cards that may not be in the deck, each with how many copies of it may not (all, or those past its limit).
   * `swappable`: one of them is in the main deck, where Fix can trade it out.
   */
  const illegal = useMemo(() => {
    // The analysis knows the deck it read, the pool also the deck the round has made of it: both together, so the
    // verdict never turns from balanced to illegal as the pool arrives.
    const banned = new Set<CardId>(poolIllegalIds ?? []);
    const limits = new Map<CardId, number>();
    for (const issue of analysis.issues) {
      if (issue.cardId === undefined) continue;
      if (NOT_ALLOWED.has(issue.code)) banned.add(issue.cardId);
      else if (issue.code === "SINGLETON_VIOLATION" && issue.limit !== undefined) limits.set(issue.cardId, issue.limit);
    }
    const over = (card: CardSummary, quantity: number) =>
      banned.has(card.id) ? quantity : Math.max(0, quantity - (limits.get(card.id) ?? quantity));
    const held = new Map<CardId, DeckEntry>();
    for (const { card, quantity } of [...after, ...companion]) {
      held.set(card.id, { card, quantity: (held.get(card.id)?.quantity ?? 0) + quantity });
    }
    const cards = [...held.values()].flatMap(({ card, quantity }) => {
      const copies = over(card, quantity);
      return copies > 0 ? [{ card, quantity: copies }] : [];
    });
    return {
      cards,
      count: cards.reduce((n, e) => n + e.quantity, 0),
      swappable: main.some((e) => over(e.card, e.quantity) > 0),
    };
  }, [analysis, after, companion, main, poolIllegalIds]);

  const tagsOf = useCardTags([...analysis.deck.commanders, ...counted.map((e) => e.card.id)]);
  const sweeperOf = useSweepers(
    counted.map((e) => e.card),
    tagsOf,
  );
  // Not memoised: a text arriving changes what `sweeperOf` answers, not what it is made from.
  const coverage = coverageCounts(
    counted.map((e) => ({ cardId: e.card.id, quantity: e.quantity })),
    tagsOf,
    sweeperOf,
  );

  // The round's deck, not `journey.companion`, which holds one companion however many the deck lists.
  const problems = deckLegalityProblems(analysis.issues, journey.deck);

  return {
    cardsFor,
    illegal,
    coverage,
    verdict: reviewVerdict(report, illegal.count, journey.openSlots, problems),
    issues: reviewIssues(report, illegal.count, journey.openSlots, problems),
  };
}
