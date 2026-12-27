/**
 * Pairs in one request (v63): which of the deck's weaker cards get a look and which replacements stay with each. Pure,
 * shared by the route and the mock APIs, over the cuts and swaps they already rank.
 */
import type { CardId, CutSuggestion, DeckInput, SwappedCard, SwapPairing, SwapPairsPurpose, SwapSuggestion } from '../contract';
import { isFrontLand } from '../scoring/add';
import { couldUpgrade } from '../shop/upgrades';
import { copiesInDeck, type JourneyState } from './journey';
import { DEFAULT_SWAP_LIMIT, swapDeal } from './swap-lead';

/**
 * How far each purpose looks: the cuts asked for, the weaker cards among them that get replacements, and how many
 * replacements each is ranked with.
 */
export const PAIR_LIMITS: Readonly<Record<SwapPairsPurpose, { cuts: number; targets: number; replacements: number }>> = {
  // Swap deals the cut list as it comes, the mandatory cuts aside: a sitting of at most twenty.
  swap: { cuts: 20, targets: 20, replacements: DEFAULT_SWAP_LIMIT },
  // The lands among the cuts are left out and twenty are still wanted; the player's own cards lead each list, and what
  // Upgrades wants comes after them.
  upgrades: { cuts: 40, targets: 20, replacements: 20 },
};

/** The deck as it was before the round's swaps: the deck the weaker cards are read from, so picking one moves no other. */
export function deckBeforeSwapped(deck: DeckInput, swapped: readonly SwappedCard[]): DeckInput {
  const cards = deck.cards.map((entry) => ({ ...entry }));
  const mainEntry = (cardId: number) => cards.find((e) => e.section === 'main' && e.cardId === cardId && e.quantity > 0);
  // Newest first, so a card swapped in and out again is put back in order.
  for (const { targetId, replacementId } of [...swapped].reverse()) {
    const incoming = mainEntry(replacementId);
    if (!incoming) continue;
    incoming.quantity--;
    const outgoing = mainEntry(targetId);
    if (outgoing) outgoing.quantity++;
    else cards.push({ cardId: targetId, quantity: 1, section: 'main' });
  }
  return { commanders: deck.commanders, cards: cards.filter((e) => e.quantity > 0) };
}

/** The cuts that get replacements. A card already swapped out is decided, so it gets none. */
export function pairTargets(purpose: SwapPairsPurpose, cuts: readonly CutSuggestion[], swapped: readonly SwappedCard[]): CutSuggestion[] {
  const out = new Set<number>(swapped.map((s) => s.targetId));
  return cuts
    .filter((cut) => (purpose === 'swap' ? cut.severity === 'suggested' : !isFrontLand(cut.card.typeLine)))
    .filter((cut) => !out.has(cut.card.id))
    .slice(0, PAIR_LIMITS[purpose].targets);
}

/**
 * One weaker card with what stays of its ranked replacements; null when it isn't worth a decision. 'swap' deals them by
 * the lead rule (`swapDeal`), without the cards the round already swapped out; 'upgrades' keeps those that could be one
 * (`couldUpgrade`, read loosely: the screen knows which cards are mass removal and what the deck can spare).
 */
export function pairUp(
  purpose: SwapPairsPurpose,
  cut: CutSuggestion,
  ranked: readonly SwapSuggestion[],
  swapped: readonly SwappedCard[],
): SwapPairing | null {
  if (purpose === 'upgrades') {
    const replacements = ranked.filter((by) => couldUpgrade(cut, by, false));
    return replacements.length > 0 ? { cut, replacements } : null;
  }
  const out = new Set<number>(swapped.map((s) => s.targetId));
  const replacements = swapDeal(
    cut.corpus,
    ranked.filter((by) => !out.has(by.card.id)),
  );
  return replacements ? { cut, replacements } : null;
}

/**
 * The Swap step's cards over one deck before swaps. `targets` keeps its order as answers for newer decks arrive, since
 * the step deals it by position; a card whose pair is gone stays on it, stepped over and not counted.
 */
export interface SwapStepList {
  targets: CutSuggestion[];
  /** Each card worth a decision with its replacements, the lead first, for the deck the latest answer was for. */
  replacements: ReadonlyMap<CardId, SwapSuggestion[]>;
}

/**
 * The list after an answer: the cards already on it keep their places, new ones go on the end. A first answer leads with
 * the cards swapped earlier in the round that it no longer names, so every swap stays on the list. `never` holds what the
 * step doesn't deal: cards the round just put in and combo pieces.
 */
export function swapStepList(
  previous: SwapStepList | null,
  pairs: readonly SwapPairing[],
  state: JourneyState,
  never: ReadonlySet<CardId>,
): SwapStepList {
  const dealt = pairs.filter((p) => !never.has(p.cut.card.id));
  const named = new Set(dealt.map((p) => p.cut.card.id));
  const kept =
    previous?.targets ??
    state.swaps
      .filter((s) => !named.has(s.target.id))
      .map((s): CutSuggestion => ({ card: s.target, cutScore: 0, reasons: [], severity: 'suggested', corpus: null, owned: null }));
  const listed = new Set(kept.map((t) => t.card.id));
  return {
    targets: [...kept, ...dealt.map((p) => p.cut).filter((cut) => !listed.has(cut.card.id))],
    replacements: new Map(dealt.map((p) => [p.cut.card.id, p.replacements])),
  };
}

/**
 * What the step counts: `decided` cards swapped or kept, and `open` ones still to decide, each with a pair and still in
 * the deck. A card with nothing better is neither.
 */
export function swapStepCounts(list: SwapStepList, state: JourneyState): { decided: number; open: number } {
  const swapped = new Set(state.swaps.map((s) => s.target.id));
  const kept = new Set(state.keptInReplace);
  let decided = 0;
  let open = 0;
  for (const { card } of list.targets) {
    if (swapped.has(card.id) || kept.has(card.id)) decided++;
    else if (list.replacements.has(card.id) && copiesInDeck(state, card.id) > 0) open++;
  }
  return { decided, open };
}
