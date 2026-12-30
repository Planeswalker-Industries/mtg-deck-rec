import type { CollectionCopies } from "@mtg/core/collection";
import type { CardSummary, RecContext, SwapResult } from "@mtg/core/contract";
import { ownedOnly, SHARED_SWAP_POOL, type SwapPool, type SwapRankPool } from "@mtg/core/scoring";
import { cacheLife, cacheTag } from "next/cache";
import { BUILD_POPULAR_TILES } from "../constants";
import { loadCardAlternatives, loadCardPage, type CardAlternatives, type CardPageData } from "./card-page";
import {
  BUILD_POPULAR_POOL,
  loadCommanderIndex,
  loadMostBuiltCommanders,
  loadPopularCommanders,
  popularKeys,
  type BuildPopular,
  type CommanderIndexEntry,
  type PopularCommander,
} from "./commander-index";
import { loadCommanderCards, loadCommanderPage, type CommanderPage } from "./commander-page";
import { loadCorpusConfig, loadTopdeckCounted } from "./corpus";
import { indexedByDecks, loadIndexedCards, loadIndexedDecks, type IndexedCard, type IndexedDeck } from "./indexing";
import { type HomeShowcase, loadHomeShowcase } from "./home-showcase";
import { loadCollectionPreview, type CollectionPreview } from "./collection-preview";
import { availabilityFor } from "./collection-availability";
import {
  DEFAULT_SWAP_LIMIT,
  getSwapSuggestions,
  loadSwapInputs,
  loadSwapPool,
  NotFoundError,
  openSwapPools,
  rankServedSwap,
  swapGuard,
} from "./recs";
import { createPublicClient, type PublicClient } from "./supabase";

/**
 * The deck-independent part of a swap (candidates, card data, tags, play rates), cached per target card, commander(s)
 * and Game Changer setting. It changes only when the catalog, tags or corpus are rebuilt (tag "recs").
 */
async function sharedSwapPool(targetCardId: number, commanderIds: number[], includeGameChangers: boolean): Promise<SwapPool | null> {
  "use cache";
  cacheLife("hours");
  cacheTag("recs", `swap:${targetCardId}`);
  return loadSwapPool(createPublicClient(), {
    targetCardId,
    commanderIds,
    includeGameChangers,
    excludeIds: [],
    ownedIds: null,
    poolSize: SHARED_SWAP_POOL,
  });
}

/**
 * The same for a deck's weaker cards together (the swaps route), as ranking reads it and cached as one: the request asks again as its deck changes,
 * mostly about the same cards. `targetCardIds` in ascending order, so one set of cards is one entry.
 */
async function sharedSwapPools(targetCardIds: number[], commanderIds: number[], includeGameChangers: boolean) {
  "use cache";
  cacheLife("hours");
  cacheTag("recs");
  return openSwapPools(createPublicClient(), targetCardIds, commanderIds, includeGameChangers);
}

/** Public card page data. It changes when the catalog, tags or deck corpus are rebuilt. */
export async function getCardPage(slug: string): Promise<CardPageData | null> {
  "use cache";
  cacheLife("days");
  cacheTag("catalog", "corpus", `card:${slug}`);
  return loadCardPage(createPublicClient(), slug);
}

/**
 * A card page's Similar cards, cached apart from the page: a failed read throws (after its tries), so nothing is cached
 * and the next view reads again. It changes with the catalog, the corpus or the swap pools (tag "recs").
 */
export async function getCardAlternatives(target: CardSummary, identityMask: number): Promise<CardAlternatives> {
  "use cache";
  cacheLife("days");
  cacheTag("catalog", "corpus", "recs", `card-alternatives:${target.id}`);
  return loadCardAlternatives(createPublicClient(), target, identityMask);
}

/** The deck sources card and commander pages credit beside Archidekt. */
export interface CorpusCredits {
  /** TopDeck.gg's tournament decks count in the corpus. */
  topdeck: boolean;
}

/**
 * Which sources the corpus counts, for the pages' credit lines. Tagged "corpus": flipping the TopDeck switch queues a
 * precompute, whose revalidation brings the credit in or out with the numbers it credits.
 */
export async function getCorpusCredits(): Promise<CorpusCredits> {
  "use cache";
  cacheLife("days");
  cacheTag("corpus");
  return { topdeck: await loadTopdeckCounted(createPublicClient()) };
}

/**
 * What the sitemaps list: the saved decks open to search, and the indexed card and commander pages (`indexedByDecks`, the same rule their pages' robots
 * follow) with when each last changed, and the full commander index, which the /commanders letter pages list whatever
 * their deck count.
 */
export async function getSitemapData(): Promise<{
  cards: IndexedCard[];
  commanders: CommanderIndexEntry[];
  decks: IndexedDeck[];
  index: CommanderIndexEntry[];
}> {
  "use cache";
  cacheLife("days");
  cacheTag("catalog", "corpus");
  const db = createPublicClient();
  const [{ settings }, index] = await Promise.all([loadCorpusConfig(db), getCommanderIndex()]);
  return {
    cards: await loadIndexedCards(db, settings),
    decks: await loadIndexedDecks(db),
    commanders: index.filter((entry) => indexedByDecks(entry.deckCount, settings)),
    index,
  };
}

/** Every commander key with a page, for the /commanders index. Same set and tags as the sitemap's commander slugs. */
export async function getCommanderIndex(): Promise<CommanderIndexEntry[]> {
  "use cache";
  cacheLife("days");
  cacheTag("catalog", "corpus");
  return loadCommanderIndex(createPublicClient());
}

/** The most-built commanders with their cards, for the /commanders grid. */
export async function getPopularCommanders(): Promise<PopularCommander[]> {
  "use cache";
  cacheLife("days");
  cacheTag("catalog", "corpus");
  return loadPopularCommanders(createPublicClient(), await getCommanderIndex());
}

/** The build start's Popular commanders: the hub's first tiles, and the deeper pool a collection's tiles come from. */
export async function getBuildPopular(): Promise<BuildPopular> {
  "use cache";
  cacheLife("days");
  cacheTag("catalog", "corpus");
  // The top of the index in one read: Build is a landing page, and a cold instance shouldn't page through every key.
  const db = createPublicClient();
  const [top, credits] = await Promise.all([loadMostBuiltCommanders(db, BUILD_POPULAR_POOL), getCorpusCredits()]);
  const popular = await loadPopularCommanders(db, top);
  return { commanders: popular.slice(0, BUILD_POPULAR_TILES), pool: popularKeys(top), topdeck: credits.topdeck };
}

/** The commanders a slug names (`loadCommanderCards`), for Build's picker. They change with the catalog and the corpus. */
export async function getCommanderCards(slug: string): Promise<CardSummary[] | null> {
  "use cache";
  cacheLife("days");
  cacheTag("catalog", "corpus", `commander:${slug}`, `card:${slug}`);
  return loadCommanderCards(createPublicClient(), slug);
}

/** Public commander page data. It only changes when the deck corpus is rebuilt (tag "corpus"). */
export async function getCommanderPage(slug: string): Promise<CommanderPage | null> {
  "use cache";
  cacheLife("days");
  cacheTag("corpus", `commander:${slug}`);
  return loadCommanderPage(createPublicClient(), slug);
}

const ascending = (ids: readonly number[]) => [...new Set<number>(ids)].sort((a, b) => a - b);

/** `openSwapPools` through the cache, in the order asked for. */
export async function cachedOpenPools(
  _db: PublicClient,
  targetCardIds: readonly number[],
  commanderIds: readonly number[],
  includeGameChangers: boolean,
): Promise<(SwapRankPool | null)[]> {
  if (targetCardIds.length === 0) return [];
  const ids = ascending(targetCardIds);
  const pools = await sharedSwapPools(ids, ascending(commanderIds), includeGameChangers);
  const byId = new Map(ids.map((id, at) => [id, pools[at] ?? null]));
  return targetCardIds.map((id) => byId.get(id) ?? null);
}

export const cachedOpenPool = (_db: PublicClient, targetCardId: number, commanderIds: readonly number[], includeGameChangers: boolean) =>
  sharedSwapPool(targetCardId, ascending(commanderIds), includeGameChangers);

/**
 * Swap suggestions for the swap route. Collection-less requests share the cached pool and only rank it for this deck.
 * 'only' mode reads the user's own pool uncached, with the cached one beside it for the buy list. Kept apart from
 * recs.ts so scripts can run the recommendation code outside Next.js.
 */
export async function getCachedSwapSuggestions(
  db: PublicClient,
  {
    context,
    collection,
    targetCardId,
    limit,
  }: { context: RecContext; collection: CollectionCopies | null; targetCardId: number; limit?: number },
): Promise<SwapResult> {
  // 'only' mode narrows the pool to the user's cards; 'first' ranks the same pool everyone gets, so it shares the cache.
  if (collection && ownedOnly(context)) {
    return getSwapSuggestions(db, {
      context,
      collection,
      targetCardId,
      ...(limit === undefined ? {} : { limit }),
      buyPool: cachedOpenPool,
    });
  }
  // The twin groups behind availability are cached per instance, so this rarely costs a read; the stand-ins' rows go out
  // with the rest, as on the uncached path, so an owned twin counts as owned here too.
  const available = await availabilityFor(db, collection);
  const [pool, inputs] = await Promise.all([
    cachedOpenPool(db, targetCardId, context.deck.commanders, context.includeGameChangers),
    loadSwapInputs(db, context, available),
  ]);
  if (!pool) throw new NotFoundError(`Card ${targetCardId} is not in the catalog.`);
  const canSwap = await swapGuard(db, context, targetCardId, inputs.bracket);
  return rankServedSwap(db, inputs, { targetCardId, pool, limit: limit ?? DEFAULT_SWAP_LIMIT, canSwap });
}

/**
 * The homepage's Commanders & Decks. Minutes, not days: a new or hidden deck should show or drop off soon, and the
 * visitor counts move through the day. Creating the client is itself guarded so a missing configuration still renders
 * the section from the fixture (CI has no catalog).
 */
export async function getHomeShowcase(): Promise<HomeShowcase> {
  "use cache";
  cacheLife("minutes");
  cacheTag("home-showcase");
  let db: PublicClient | null = null;
  try {
    db = createPublicClient();
  } catch {
    db = null;
  }
  return loadHomeShowcase(db);
}

/**
 * A shared collection's link preview (`loadCollectionPreview`); null when the code is unknown or not shared. Cached so a
 * crawler's hits, one for the page and one for its image, don't each load a large collection. It can lag the collection by
 * the cache's lifetime, which a preview can live with.
 */
export async function getCollectionPreview(code: string): Promise<CollectionPreview | null> {
  "use cache";
  cacheLife("hours");
  cacheTag(`collection:${code}`);
  return loadCollectionPreview(createPublicClient(), code);
}
