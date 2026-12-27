import type { CollectionCopies } from "@mtg/core/collection";
import type { CardId, RecContext, SwappedCard, SwapPairsPurpose, SwapPairsResult, SwapSuggestion } from "@mtg/core/contract";
import { deckBeforeSwapped, PAIR_LIMITS, pairTargets, pairUp } from "@mtg/core/journey";
import {
  ownedOnly,
  SWAP_POOL_SIZE,
  type RankCard,
  type RankedSwap,
  type SwapPoolCandidate,
  type SwapRankCandidate,
  type SwapRankPool,
} from "@mtg/core/scoring";
import { availabilityFor } from "./collection-availability";
import {
  getCutSuggestions,
  loadSwapInputs,
  mainCopies,
  openSwapPools,
  rankServedSwapPool,
  swapGuard,
  withCandidateRulesText,
} from "./recs";
import { COMBO_ROW_LIMIT, loadDeckCombos, loadServedSwapRanks, loadSwapShown, type SwapPairAsked } from "./serving";
import type { PublicClient } from "./supabase";

/** Whether a candidate came with all it shows: from a database without serving_swap_ranks, or a cached answer of one. */
const isShown = (candidate: SwapRankCandidate): candidate is SwapPoolCandidate => "matchedTags" in candidate;

interface RankedPair {
  targetId: number;
  ranked: RankedSwap;
  /** The shown card in this target's pools: the candidate, or the owned twin standing in for it. Null for a twin outside them. */
  shownAs: SwapRankCandidate | null;
}

const askedOf = ({ targetId, ranked }: RankedPair): SwapPairAsked => ({ targetId, cardId: ranked.candidate.cardId, match: ranked.match });

/**
 * Ranked replacements with what they show: their cards whole, with their roles and tag matches, read for these alone.
 * One whose card is gone shows nothing: cached pools can still rank a card the catalog has since dropped.
 */
async function showSwaps(
  db: PublicClient,
  pairs: readonly RankedPair[],
  standIns: ReadonlyMap<number, RankCard>,
): Promise<(pair: RankedPair) => SwapSuggestion[]> {
  const shown = await loadSwapShown(
    db,
    pairs.flatMap(({ shownAs }) => (shownAs && !isShown(shownAs) ? [shownAs.cardId] : [])),
    pairs.filter((p) => !isShown(p.ranked.candidate)).map(askedOf),
  );
  return (pair) => {
    const { candidate, card: facts, ...rest } = pair.ranked;
    const { shownAs } = pair;
    const read = shownAs && (isShown(shownAs) ? { summary: shownAs.card.summary, roles: shownAs.roles } : shown.cards.get(shownAs.cardId));
    const summary = read?.summary ?? standIns.get(facts.id)?.summary;
    if (!summary) return [];
    const suggestion: SwapSuggestion = {
      ...rest,
      // The ranking's facts go last: they carry the player's store's price.
      card: { ...summary, ...facts, roles: [...(read?.roles ?? [])] },
      matchedTags: isShown(candidate) ? candidate.matchedTags : shown.matchesOf(askedOf(pair)),
    };
    return [suggestion];
  };
}

/**
 * The deck's weaker cards with their replacements in one request (v63), for the Swap step and for Upgrades: the cuts
 * and swaps the routes for them rank, with what a deck's lists share read once, and the cards and tag matches read last,
 * for the replacements that won. Kept apart from recs-cache.ts so scripts
 * can run it outside Next.js; the route passes its cached pools.
 */
export async function getSwapPairs(
  db: PublicClient,
  {
    context,
    collection = null,
    purpose,
    swapped = [],
    openPools = openSwapPools,
  }: {
    context: RecContext;
    collection?: CollectionCopies | null;
    purpose: SwapPairsPurpose;
    swapped?: readonly SwappedCard[] | undefined;
    openPools?: typeof openSwapPools;
  },
): Promise<SwapPairsResult> {
  const limits = PAIR_LIMITS[purpose];
  const { commanders } = context.deck;
  const available = await availabilityFor(db, collection);
  const only = available !== null && ownedOnly(context);
  const [cuts, inputs, deckCombos] = await Promise.all([
    getCutSuggestions(db, { context: { ...context, deck: deckBeforeSwapped(context.deck, swapped) }, collection, limit: limits.cuts }),
    loadSwapInputs(db, context, available),
    loadDeckCombos(db, mainCopies(context), commanders, true),
  ]);
  const targets = pairTargets(purpose, cuts.suggestions, swapped);
  const ids = targets.map((t) => t.card.id);
  // Which cards are weak is known only now, so their pools are a second round: one read for all of them, two in 'only' mode.
  const [open, own] = await Promise.all([
    openPools(db, ids, commanders, context.includeGameChangers),
    only
      ? loadServedSwapRanks(db, {
          targetCardIds: ids,
          commanderIds: commanders,
          includeGameChangers: context.includeGameChangers,
          excludeIds: [...new Set([...commanders, ...context.deck.cards.map((c) => c.cardId)])],
          ownedIds: available.poolIds(),
          poolSize: SWAP_POOL_SIZE,
        })
      : null,
  ]);
  // The companion's rules text for every candidate at once, so no card's list reads it again.
  const candidates = [...open, ...(own?.values() ?? [])].flatMap((pool) => pool?.candidates.map((c) => c.cardId) ?? []);
  const shared = { ...inputs, companion: await withCandidateRulesText(db, inputs.companion, candidates) };
  // A read cut short at its limit can miss a combo one card's own read would find: then each card reads its own.
  const allCombos = deckCombos.filter((c) => c.missing !== null).length < COMBO_ROW_LIMIT;

  const ranked = await Promise.all(
    targets.map(async (cut, at): Promise<RankedPair[]> => {
      const id: CardId = cut.card.id;
      const pool: SwapRankPool | null | undefined = own ? own.get(id) : open[at];
      // A card missing from the catalog has no replacements.
      if (!pool) return [];
      const canSwap = await swapGuard(db, context, id, shared.bracket, allCombos ? deckCombos : undefined);
      const everyone = own ? (open[at] ?? null) : null;
      const { suggestions } = await rankServedSwapPool(db, shared, {
        targetCardId: id,
        pool,
        open: everyone,
        limit: limits.replacements,
        canSwap,
      });
      const inPools = (cardId: number) =>
        pool.candidates.find((c) => c.cardId === cardId) ?? everyone?.candidates.find((c) => c.cardId === cardId) ?? null;
      return suggestions.map((suggestion) => ({
        targetId: id,
        ranked: suggestion,
        shownAs: suggestion.card.id === suggestion.candidate.cardId ? suggestion.candidate : inPools(suggestion.card.id),
      }));
    }),
  );
  const show = await showSwaps(db, ranked.flat(), inputs.standIns);
  const pairs = targets.map((cut, at) => pairUp(purpose, cut, (ranked[at] ?? []).flatMap(show), swapped));
  return { mode: cuts.mode, confidence: cuts.confidence, pairs: pairs.filter((p) => p !== null) };
}
