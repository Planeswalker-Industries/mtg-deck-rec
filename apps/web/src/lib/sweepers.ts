import type { CardId, CardRules, CardSummary, TagRef } from "@mtg/core/contract";
import { classifySweeper, isSweeper, sentenceText, UNCLEAR_SWEEPER, type Sweeper, type SweeperOf, type TagsOf } from "@mtg/core/journey";
import { useCardRules } from "@/lib/card-rules";

/** Each card's kind, read from its text once. */
const read = new WeakMap<CardRules, Sweeper>();

/**
 * What a sweeper-tagged card does (`classifySweeper`), from its rules as `useCardRules` gives them: undefined while they
 * are on their way, "unclear" for a card the catalog has nothing for.
 */
export function sweeperFrom(
  card: CardSummary,
  tags: readonly TagRef[] | null | undefined,
  rules: CardRules | null | undefined,
): Sweeper | undefined {
  if (rules === undefined) return undefined;
  if (rules === null) return UNCLEAR_SWEEPER;
  let found = read.get(rules);
  if (!found) {
    const { name, typeLine, keywords } = card;
    found = classifySweeper({ typeLine, keywords, text: sentenceText({ name, typeLine, keywords, tags: tags ?? [] }, rules) });
    read.set(rules, found);
  }
  return found;
}

/** The kinds of the sweeper-tagged cards among `cards`, asking for the text of those alone. */
export function useSweepers(cards: readonly CardSummary[], tagsOf: TagsOf): SweeperOf {
  const swept = new Map<CardId, CardSummary>(cards.filter((card) => isSweeper(tagsOf(card.id))).map((card) => [card.id, card]));
  const rulesFor = useCardRules([...swept.keys()]);
  return (id) => {
    const card = swept.get(id);
    return card && sweeperFrom(card, tagsOf(id), rulesFor(id));
  };
}
