import type { CollectionCopies } from "@mtg/core/collection";
import type { CardId, RecContext, SwappedCard, SwapPairing, SwapPairsPurpose, SwapPairsResult } from "@mtg/core/contract";
import { deckBeforeSwapped, PAIR_LIMITS, pairTargets, pairUp } from "@mtg/core/journey";
import { ownedOnly, SWAP_POOL_SIZE, type SwapPool } from "@mtg/core/scoring";
import { availabilityFor } from "./collection-availability";
import { getCutSuggestions, loadSwapInputs, mainCopies, openSwapPools, rankServedSwap, swapGuard, withCandidateRulesText } from "./recs";
import { COMBO_ROW_LIMIT, loadDeckCombos, loadServedSwapPools } from "./serving";
import type { PublicClient } from "./supabase";

/**
 * The deck's weaker cards with their replacements in one request (v63), for the Swap step and for Upgrades: the cuts
 * and swaps the routes for them rank, with what a deck's lists share read once. Kept apart from recs-cache.ts so scripts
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
      ? loadServedSwapPools(db, {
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

  const pairs = await Promise.all(
    targets.map(async (cut, at): Promise<SwapPairing | null> => {
      const id: CardId = cut.card.id;
      const pool: SwapPool | null | undefined = own ? own.get(id) : open[at];
      // A card missing from the catalog has no replacements.
      if (!pool) return null;
      const canSwap = await swapGuard(db, context, id, shared.bracket, allCombos ? deckCombos : undefined);
      const { suggestions } = await rankServedSwap(db, shared, {
        targetCardId: id,
        pool,
        open: own ? open[at] : null,
        limit: limits.replacements,
        canSwap,
      });
      return pairUp(purpose, cut, suggestions, swapped);
    }),
  );
  return { mode: cuts.mode, confidence: cuts.confidence, pairs: pairs.filter((p) => p !== null) };
}
