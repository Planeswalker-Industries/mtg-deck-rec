import type { CollectionCopies } from "@mtg/core/collection";
import type { CardSummary, RecContext, SwapResult } from "@mtg/core/contract";
import { bracketExclusions, mainDeckIds, monthOf, ownedOnly, rankSwaps, SHARED_SWAP_POOL, type SwapPool } from "@mtg/core/scoring";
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
import { loadCommanderPage, type CommanderPage } from "./commander-page";
import { loadCorpusConfig, loadTopdeckCounted } from "./corpus";
import { indexedByDecks, loadIndexedCards, type IndexedCard } from "./indexing";
import { type HomeShowcase, loadHomeShowcase } from "./home-showcase";
import { sharedCollection } from "./account-collection";
import { loadBracketBasics } from "./brackets";
import { availabilityFor, loadStandIns } from "./collection-availability";
import { loadDiscoverExample, mockDiscoverExample, type DiscoverExample } from "./discover-example";
import {
  DEFAULT_SWAP_LIMIT,
  getSwapSuggestions,
  loadCompanion,
  loadOwnedBoost,
  loadSwapPool,
  NotFoundError,
  swapGuard,
  swapWithRoles,
  withCandidateRulesText,
} from "./recs";
import { loadDeckScoringConfig, selectDeckScoring } from "./scoring-config";
import { loadDeckAffinity } from "./serving";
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
 * The example page's matches and built deck (`loadDiscoverExample`): the same for everyone, so read once and kept. A
 * failed read throws, so nothing is cached and the next view reads again. It changes with the catalog and the corpus.
 * Remote, unlike the others here: the read takes seconds and the page has no rate limit, and an instance's own memory
 * is rarely still there for the next visitor.
 */
export async function getDiscoverExample(): Promise<DiscoverExample> {
  "use cache: remote";
  cacheLife("days");
  cacheTag("catalog", "corpus", "recs", "discover-example");
  if (process.env.NEXT_PUBLIC_USE_MOCKS === "1") return mockDiscoverExample();
  return loadDiscoverExample(createPublicClient());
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
 * What the sitemaps list: the indexed card and commander pages (`indexedByDecks`, the same rule their pages' robots
 * follow) with when each last changed, and the full commander index, which the /commanders letter pages list whatever
 * their deck count.
 */
export async function getSitemapData(): Promise<{ cards: IndexedCard[]; commanders: CommanderIndexEntry[]; index: CommanderIndexEntry[] }> {
  "use cache";
  cacheLife("days");
  cacheTag("catalog", "corpus");
  const db = createPublicClient();
  const [{ settings }, index] = await Promise.all([loadCorpusConfig(db), getCommanderIndex()]);
  return {
    cards: await loadIndexedCards(db, settings),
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

/** Public commander page data. It only changes when the deck corpus is rebuilt (tag "corpus"). */
export async function getCommanderPage(slug: string): Promise<CommanderPage | null> {
  "use cache";
  cacheLife("days");
  cacheTag("corpus", `commander:${slug}`);
  return loadCommanderPage(createPublicClient(), slug);
}

const cachedOpenPool = (_db: PublicClient, targetCardId: number, commanderIds: readonly number[], includeGameChangers: boolean) =>
  sharedSwapPool(
    targetCardId,
    [...new Set<number>(commanderIds)].sort((a, b) => a - b),
    includeGameChangers,
  );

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
  const mainIds = mainDeckIds(context);
  const [pool, ownedBoost, settings, standIns, bracket, deckAffinity, deckCompanion] = await Promise.all([
    cachedOpenPool(db, targetCardId, context.deck.commanders, context.includeGameChangers),
    loadOwnedBoost(db, context),
    loadDeckScoringConfig(),
    loadStandIns(db, available),
    loadBracketBasics(db),
    loadDeckAffinity(db, mainIds, context.deck.commanders),
    loadCompanion(db, context),
  ]);
  if (!pool) throw new NotFoundError(`Card ${targetCardId} is not in the catalog.`);
  const excluded = bracketExclusions({ ...bracket, combos: [] }, context.bracket);
  // The shared pool knows no deck, so a companion's condition is applied here, after the cache.
  const companion = await withCandidateRulesText(
    db,
    deckCompanion,
    pool.candidates.map((c) => c.cardId),
  );
  const { scoring, easeFor } = selectDeckScoring(settings, "swap", deckAffinity.ease, mainIds, targetCardId);
  return swapWithRoles(
    rankSwaps(pool, {
      catalog: bracket.catalog,
      canSwap: await swapGuard(db, context, targetCardId, bracket),
      context,
      limit: limit ?? DEFAULT_SWAP_LIMIT,
      ownedBoost,
      scoring,
      availability: available,
      standIns,
      excluded,
      affinity: deckAffinity.affinity,
      learned: scoring.learned,
      month: monthOf(new Date()),
      easeFor,
      companion,
    }),
    pool,
  );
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
 * How many copies a shared collection holds, for its link preview; null when the code is unknown or not shared. Cached
 * so a crawler's hit doesn't load a large collection on top of the page's own read. A count can lag the collection by
 * up to the cache's lifetime, which a preview can live with.
 */
export async function getSharedCollectionCopies(code: string): Promise<number | null> {
  "use cache";
  cacheLife("hours");
  cacheTag(`collection:${code}`);
  const shared = await sharedCollection(createPublicClient(), code);
  return shared ? shared.entries.reduce((sum, entry) => sum + entry.quantity, 0) : null;
}
