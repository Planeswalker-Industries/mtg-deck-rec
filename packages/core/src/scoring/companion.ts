import type { CardSummary, RecContext } from '../contract';
import {
  companionBreaks,
  companionRule,
  companionTest,
  type CompanionCardFacts,
  type CompanionDeck,
  type CompanionRule,
} from '../formats/commander/companion';
import type { RankCard } from './rank';

/**
 * A deck's companion as ranking reads it (T126). Add, Swap, Fix and combo completion drop the candidates that break its
 * condition (a hard filter, not a weight), and Cut deals the 99's breaking cards first, as mandatory.
 */
export interface RankCompanion {
  rule: CompanionRule;
  /** The starting deck the condition is checked against: the commanders and the 99, each once with its copies. */
  deck: CompanionDeck;
  /** Front-face rules text by card id, for the deck and the candidates; loaded only for a rule with `needsRulesText`. */
  rulesText?: ReadonlyMap<number, string>;
}

/** A card's companion facts from its summary; the rules text where it was loaded. */
export function companionFactsOf(card: CardSummary, rulesText?: ReadonlyMap<number, string>, quantity = 1): CompanionCardFacts {
  const oracleText = rulesText?.get(card.id);
  return {
    id: card.id,
    typeLine: card.typeLine,
    manaValue: card.manaValue,
    manaCost: card.manaCost,
    keywords: card.keywords,
    quantity,
    ...(oracleText === undefined ? {} : { oracleText }),
  };
}

/** The deck's companion entry, if it has one. */
export const companionEntryOf = (context: RecContext) => context.deck.cards.find((c) => c.section === 'companion') ?? null;

/**
 * The companion for a request's deck from its cards' rows (the companion, the commanders and the 99): null without a
 * companion entry, or when that card isn't a companion. A card without a row is left out of the check.
 */
export function rankCompanionOf(
  context: RecContext,
  cards: ReadonlyMap<number, RankCard>,
  rulesText?: ReadonlyMap<number, string>,
): RankCompanion | null {
  const entry = companionEntryOf(context);
  const name = entry ? cards.get(entry.cardId)?.summary.name : undefined;
  const rule = name ? companionRule(name) : null;
  if (!rule) return null;
  const copies = new Map<number, number>();
  for (const e of context.deck.cards) if (e.section === 'main') copies.set(e.cardId, (copies.get(e.cardId) ?? 0) + e.quantity);
  const facts = (id: number, quantity = 1) => {
    const card = cards.get(id);
    return card ? [companionFactsOf(card.summary, rulesText, quantity)] : [];
  };
  return {
    rule,
    deck: {
      commanders: context.deck.commanders.flatMap((id) => facts(id)),
      cards: [...copies].flatMap(([id, quantity]) => facts(id, quantity)),
    },
    ...(rulesText ? { rulesText } : {}),
  };
}

/** A test that a candidate (one copy) breaks the companion's condition; never true without a companion. */
export function companionRejects(companion: RankCompanion | null | undefined): (card: CardSummary) => boolean {
  if (!companion) return () => false;
  const breaks = companionTest(companion.rule, companion.deck);
  return (card) => breaks(companionFactsOf(card, companion.rulesText));
}

/** `excluded` with the cards the companion rejects added; the same set without a companion. */
export function withCompanionExclusions(
  excluded: ReadonlySet<number>,
  cards: ReadonlyMap<number, RankCard>,
  companion: RankCompanion | null | undefined,
): ReadonlySet<number> {
  if (!companion) return excluded;
  const rejects = companionRejects(companion);
  return new Set([...excluded, ...[...cards].flatMap(([id, card]) => (rejects(card.summary) ? [id] : []))]);
}

/** The 99's cards that break the condition, as Cut deals them; empty without a companion. Commanders never count here. */
export function companionCutIds(companion: RankCompanion | null | undefined): ReadonlySet<number> {
  if (!companion) return new Set();
  const commanders = new Set<number>(companion.deck.commanders.map((c) => c.id));
  return new Set(companionBreaks(companion.rule, companion.deck).filter((id) => !commanders.has(id)));
}
