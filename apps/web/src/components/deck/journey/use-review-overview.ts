"use client";

import { useMemo } from "react";
import type { CardId, CardSummary, DeckAnalysis, DeckIssueCode } from "@mtg/core/contract";
import {
  colourlessLandsIn,
  coverageCounts,
  deckLegalityProblems,
  isBasicLand,
  manaBase,
  reviewIssues,
  reviewVerdict,
  sourceCredit,
  sourcesColour,
  type DeckStatsReport,
  type StatLine,
} from "@mtg/core/journey";
import { isFrontLand, statCardType, type DeckEntry } from "@mtg/core/scoring";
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
  const { deck } = report.mana;
  const needs = new Map(manaBase(deck.main, deck.commanders, deck.deckColours).colours.map((n) => [n.colour, n.manaValue]));
  const colourless = colourlessLandsIn(deck.main);
  const counts = (card: CardSummary, line: StatLine): boolean => {
    if (line.group === "roles") return rolesOf(card).includes(line.key);
    if (line.group === "types") return statCardType(card.typeLine) === line.key;
    if (line.group === "mana") return isFrontLand(card.typeLine) && (line.key !== "basicLands" || isBasicLand(card));
    // A colour row: any credit at all lists the card.
    const colour = sourcesColour(line.key) ?? "";
    const manaValue = needs.get(colour);
    return manaValue !== undefined && sourceCredit(card, colour, manaValue, deck.deckColours, colourless) > 0;
  };
  return new Map(report.stats.map((line) => [line.key, main.filter((e) => counts(e.card, line))]));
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

  const cardsFor: CardsFor = useMemo(() => {
    const rolesOf = (card: CardSummary) => card.roles ?? analysis.cardRoles[card.id] ?? [];
    const byLine = report ? cardsByLine(report, main, rolesOf) : new Map<string, DeckEntry[]>();
    return (line) => byLine.get(line.key) ?? [];
  }, [report, main, analysis]);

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

  const tagsOf = useCardTags([...analysis.deck.commanders, ...main.map((e) => e.card.id)]);
  const sweeperOf = useSweepers(
    main.map((e) => e.card),
    tagsOf,
  );
  // Not memoised: a text arriving changes what `sweeperOf` answers, not what it is made from.
  const coverage = coverageCounts(
    main.map((e) => ({ cardId: e.card.id, quantity: e.quantity })),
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
