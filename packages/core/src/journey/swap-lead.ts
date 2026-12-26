/**
 * Which replacement the Swap step leads with (owner, 2026-12-26): never a card this commander's decks play clearly less
 * than the one going out. Pure, so the app and the evaluation (`eval:ranker --journey`) run the same code.
 *
 * It only orders what Swap already ranked. Every replacement stays in the list, to be browsed to from the one that
 * leads; where none can lead, the pair isn't worth a decision and is dealt nothing.
 */
import type { CorpusEvidence } from '../contract';
import { commanderEvidence, playedMore } from '../shop/upgrades';
import { PLAY_MARK_MIN_SHARE } from './compare';

/** Replacements Swap shows for a card when a request names no limit: the list the lead is chosen from. */
export const DEFAULT_SWAP_LIMIT = 10;

/**
 * How strict the rule is: a replacement played this much less than the card going out, or more, never leads. The gap that
 * reads "Played more", as approved on the leads it changed (owner, 2026-12-26).
 */
export const SWAP_LEAD_HOLD_SHARE = PLAY_MARK_MIN_SHARE;

/**
 * Whether the decks play `target` more than `replacement` by `SWAP_LEAD_HOLD_SHARE` or more. Only rates from the
 * commander's own decks, with enough of them, say so: without them on both sides nothing is held back.
 */
export const clearlyLessPlayed = (target: CorpusEvidence | null, replacement: CorpusEvidence | null): boolean =>
  commanderEvidence(target) && commanderEvidence(replacement) && playedMore(target, replacement, SWAP_LEAD_HOLD_SHARE);

/**
 * The replacements as Swap deals them for the card going out: the first that isn't clearly less played leads, the rest
 * follow as ranked. Null where every one is, or there are none: that card is not dealt, listed or counted.
 */
export function swapDeal<T extends { corpus: CorpusEvidence | null }>(
  target: CorpusEvidence | null,
  replacements: readonly T[],
): T[] | null {
  const lead = replacements.find((r) => !clearlyLessPlayed(target, r.corpus));
  if (lead === undefined) return null;
  return [lead, ...replacements.filter((r) => r !== lead)];
}
