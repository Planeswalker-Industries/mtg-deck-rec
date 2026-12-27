import type { Availability, CollectionCopies } from "@mtg/core/collection";
import type {
  AddResult,
  AddSuggestion,
  BuildFill,
  BuildResult,
  CardId,
  CardSummary,
  CommanderKeyId,
  CutResult,
  FixResult,
  RecContext,
  StatTargets,
  SwapResult,
  TagId,
  TagRef,
} from "@mtg/core/contract";
import {
  buildTally,
  buyLines,
  DEFAULT_SWAP_LIMIT,
  manaLetters,
  openBuyLines,
  targetsAtBracket,
  toTallyCard,
  type BuyLines,
  type DeckTally,
  type TallyEntry,
} from "@mtg/core/journey";
import {
  ADD_POOL_SIZE,
  BASIC_LAND_NAMES,
  forbidsCombos,
  overBracket,
  bracketExclusions,
  buildDeck,
  commanderCorpusScore,
  commanderPlayRates,
  companionEntryOf,
  companionRejects,
  fixIllegalIds,
  fixPool,
  mainDeckIds,
  modeOf,
  monthOf,
  ownCopies,
  ownedFirst,
  ownedOnly,
  rankAdds,
  rankCuts,
  rankCompanionOf,
  rankSwapPool,
  rankSwaps,
  SHARED_SWAP_POOL,
  SWAP_POOL_SIZE,
  type BasicColour,
  type GradeInputsOf,
  type RankedSwaps,
  type RankCard,
  type RankCompanion,
  type RoleTarget,
  type SwapPool,
  type SwapRankOptions,
  type SwapRankPool,
} from "@mtg/core/scoring";
import { loadBracketBasics } from "./brackets";
import { fetchCardsById, rankCardOf, toCardSummary, type CardRow } from "./cards";
import { availabilityFor, loadStandIns } from "./collection-availability";
import { cachedConfig } from "./config-cache";
import { changeGuard, companionRule, isTournament, maskToIdentity, underBracket, type ComboFacts } from "@mtg/core/commander";
import { fetchFrontRulesText } from "./card-rules";
import { commanderKeyCounts } from "./corpus";
import { deckStatTargets } from "./deck";
import { loadPricing } from "./pricing";
import { loadStatInputs, type StatInputs } from "./deck-stats";
import { gradedBuild, loadBuildScoringConfig, loadDeckScoringConfig, loadScoringConfig, selectDeckScoring } from "./scoring-config";
import { gradeInputsForBuild } from "./grade-inputs";
import {
  loadDeckCombos,
  loadDeckAffinity,
  loadServedAdds,
  loadServedBuild,
  loadServedCuts,
  loadServedSwapPool,
  loadServedSwapRanks,
} from "./serving";
import type { PublicClient } from "./supabase";

/**
 * Add, cut and swap suggestions: every read goes out at once (serving.ts), then `@mtg/core/scoring` ranks the rows with
 * the weights in `app_config.scoring`. Keep `next/cache` out of this file, so scripts can run it outside Next.js.
 */

export const MAX_SWAP_LIMIT = 20;
/** Replacements shown when a request names no limit (core, where the Swap lead rule reads the same list). */
export { DEFAULT_SWAP_LIMIT };
export const MAX_CUT_LIMIT = 40;
export const MAX_ADD_PER_CATEGORY = 30;
/** Fix reads every add the pool scored, then keeps each Deck stats line's best (`fixPool`). */
const EVERY_ADD = Number.POSITIVE_INFINITY;

/** The colour a colourless deck's basic land (Wastes) is filed under. */
const COLOURLESS: BasicColour = "C";

export class NotFoundError extends Error {}

/**
 * How far an owned card moves up in 'first' mode (`app_config.ownership.firstBoost`, required). Read only when that
 * mode is on; otherwise nothing moves.
 */
export async function loadOwnedBoost(db: PublicClient, context: RecContext): Promise<number> {
  if (!ownedFirst(context)) return 0;
  return cachedConfig("ownership", async () => {
    const { data, error } = await db.rpc("get_public_config", { p_key: "ownership" });
    if (error) throw new Error(`Loading collection settings failed: ${error.message}`);
    const boost = (data as { firstBoost?: unknown } | null)?.firstBoost;
    if (typeof boost !== "number" || !Number.isFinite(boost)) throw new Error("app_config.ownership.firstBoost is missing or malformed");
    return boost;
  });
}

export async function fetchTags(db: PublicClient, ids: readonly string[]): Promise<Map<string, TagRef>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const { data, error } = await db.from("tags").select("id, slug, label").in("id", unique);
  if (error) throw new Error(`Loading tags failed: ${error.message}`);
  return new Map(data.map((t) => [t.id, { id: t.id as TagId, slug: t.slug, label: t.label }]));
}

function parseRoleTargets(value: unknown): RoleTarget[] {
  const roles = (value as { roles?: unknown } | null)?.roles;
  if (!Array.isArray(roles)) return [];
  return roles.flatMap((r): RoleTarget[] => {
    const { tagId, label, target } = (r ?? {}) as Record<string, unknown>;
    return typeof tagId === "string" && typeof label === "string" && typeof target === "number" ? [{ roleId: tagId, label, target }] : [];
  });
}

export function loadRoleTargets(db: PublicClient): Promise<RoleTarget[]> {
  return cachedConfig("deck_role_targets", async () => {
    const { data, error } = await db.rpc("get_public_config", { p_key: "deck_role_targets" });
    if (error) throw new Error(`Loading role targets failed: ${error.message}`);
    return parseRoleTargets(data);
  });
}

/** The tracked roles' tags, for naming the roles a card fills. */
export function loadRoleTags(db: PublicClient): Promise<Map<string, TagRef>> {
  return cachedConfig("role_tags", async () =>
    fetchTags(
      db,
      (await loadRoleTargets(db)).map((t) => t.roleId),
    ),
  );
}

/** Suggestion cards carry their tracked roles, so Deck stats can count a card the moment it is taken (T045). */
const withRoles = <T extends { card: CardSummary }>(items: readonly T[], roles: ReadonlyMap<number, readonly string[]>): T[] =>
  items.map((item) => ({ ...item, card: { ...item.card, roles: [...(roles.get(item.card.id) ?? [])] } }));

/** A swap result with each suggestion's roles, taken from the pools' candidates (the serving read already holds them). */
export function swapWithRoles(result: SwapResult, ...pools: readonly (SwapPool | null)[]): SwapResult {
  const roles = new Map<number, readonly string[]>();
  for (const pool of pools) for (const c of pool?.candidates ?? []) if (!roles.has(c.cardId)) roles.set(c.cardId, c.roles ?? []);
  return {
    ...result,
    suggestions: withRoles(result.suggestions, roles),
    ...(result.buyList ? { buyList: withRoles(result.buyList, roles) } : {}),
  };
}

const rankCards = (rows: ReadonlyMap<number, CardRow>): Map<number, RankCard> =>
  new Map([...rows].map(([id, row]) => [id, rankCardOf(row)]));

/** The commanders' combined colour identity, as a bitmask. */
const identityMask = (commanderRows: Iterable<CardRow>): number => [...commanderRows].reduce((mask, row) => mask | row.color_identity, 0);

/** The deck's colours as the mana base reads them (`manaLetters`). */
const deckColoursOf = (commanderRows: Iterable<CardRow>): string => manaLetters(maskToIdentity(identityMask(commanderRows)));

/**
 * Deck stats' targets for the request's commanders at its bracket (T143: the asked bracket group's, when the corpus
 * carries groups), what the buying lines stop at and a build aims for.
 */
const statTargetsOf = (
  corpus: Parameters<typeof deckStatTargets>[0],
  commanderRows: Iterable<CardRow>,
  stats: StatInputs,
  bracket: Parameters<typeof deckStatTargets>[4],
  context: Pick<RecContext, "bracket" | "competitive">,
): StatTargets =>
  targetsAtBracket(
    deckStatTargets(corpus, stats, "", maskToIdentity(identityMask(commanderRows)).length, bracket),
    context.bracket,
    context.competitive,
  );

/** The request's deck as Deck stats counts it. */
function deckTally(
  context: RecContext,
  cards: ReadonlyMap<number, RankCard>,
  roles: ReadonlyMap<number, readonly string[]>,
  commanderRows: ReadonlyMap<number, CardRow>,
): DeckTally {
  const main = context.deck.cards.flatMap((entry): TallyEntry[] => {
    const card = entry.section === "main" ? cards.get(entry.cardId) : undefined;
    return card ? [{ card: toTallyCard(card.summary, roles.get(entry.cardId) ?? []), quantity: entry.quantity }] : [];
  });
  const commanders = context.deck.commanders.flatMap((id) => {
    const row = commanderRows.get(id);
    return row ? [toTallyCard(toCardSummary(row), [])] : [];
  });
  return buildTally(main, commanders);
}

/** The basic lands' card ids by colour (Wastes under C). Only a catalog sync changes them, so they are kept like the settings. */
const loadBasicLandIds = (db: PublicClient): Promise<Map<BasicColour, number>> =>
  cachedConfig("basic_land_ids", async () => {
    const names = Object.values(BASIC_LAND_NAMES);
    const { data, error } = await db.from("cards").select("id, name").in("name", names).eq("is_basic_land", true).is("deleted_at", null);
    if (error) throw new Error(`Loading the basic lands failed: ${error.message}`);
    const byName = new Map(data.map((row) => [row.name, row.id]));
    return new Map(
      (Object.entries(BASIC_LAND_NAMES) as [BasicColour, string][]).flatMap(([colour, name]) => {
        const id = byName.get(name);
        return id === undefined ? [] : [[colour, id] as const];
      }),
    );
  });

/** The basic lands' rows by colour. */
async function loadBasicLands(db: PublicClient): Promise<Map<BasicColour, RankCard>> {
  const ids = await loadBasicLandIds(db);
  const rows = await fetchCardsById(db, [...ids.values()]);
  return new Map(
    [...ids].flatMap(([colour, id]) => {
      const row = rows.get(id);
      return row ? [[colour, rankCardOf(row)] as const] : [];
    }),
  );
}

/**
 * The deck's companion as ranking reads it (T126): null, with no read, without one. The rows come with the rest of a
 * request's first round; the starting deck's rules text only when the companion's rule reads it (Zirda, Kaheera).
 */
export async function loadCompanion(db: PublicClient, context: RecContext): Promise<RankCompanion | null> {
  const entry = companionEntryOf(context);
  if (!entry) return null;
  const startingIds = [...new Set([...context.deck.commanders, ...mainDeckIds(context)])];
  const rows = await fetchCardsById(db, [entry.cardId, ...startingIds]);
  const name = rows.get(entry.cardId)?.name;
  const rule = name ? companionRule(name) : null;
  if (!rule) return null;
  const rulesText = rule.needsRulesText ? await fetchFrontRulesText(db, startingIds) : undefined;
  return rankCompanionOf(context, rankCards(rows), rulesText);
}

/**
 * The companion with the candidates' rules text added, read for these ids alone and only when its rule reads it; the
 * companion as given otherwise.
 */
export async function withCandidateRulesText(
  db: PublicClient,
  companion: RankCompanion | null,
  candidateIds: Iterable<number>,
): Promise<RankCompanion | null> {
  if (!companion?.rule.needsRulesText) return companion;
  const known = companion.rulesText ?? new Map<number, string>();
  const missing = [...new Set(candidateIds)].filter((id) => !known.has(id));
  if (missing.length === 0) return companion;
  return { ...companion, rulesText: new Map([...known, ...(await fetchFrontRulesText(db, missing))]) };
}

/** Loads replacement candidates for a card under a commander (or pair). Null when the card isn't in the catalog. */
export function loadSwapPool(
  db: PublicClient,
  input: {
    targetCardId: number;
    commanderIds: readonly number[];
    includeGameChangers: boolean;
    excludeIds: readonly number[];
    ownedIds: readonly number[] | null;
    poolSize: number;
    /** Colors candidates must fit. Defaults to the commanders' combined identity. */
    identityMask?: number | undefined;
  },
): Promise<SwapPool | null> {
  return loadServedSwapPool(db, input);
}

/** The pool every deck with these commanders shares: what 'only' mode's buy list is drawn from. */
export const openSwapPool = (db: PublicClient, targetCardId: number, commanderIds: readonly number[], includeGameChangers: boolean) =>
  loadSwapPool(db, { targetCardId, commanderIds, includeGameChangers, excludeIds: [], ownedIds: null, poolSize: SHARED_SWAP_POOL });

/** `openSwapPool` for several cards, read together as ranking reads them; null where the catalog has no such card. */
export async function openSwapPools(
  db: PublicClient,
  targetCardIds: readonly number[],
  commanderIds: readonly number[],
  includeGameChangers: boolean,
): Promise<(SwapRankPool | null)[]> {
  const pools = await loadServedSwapRanks(db, {
    targetCardIds,
    commanderIds,
    includeGameChangers,
    excludeIds: [],
    ownedIds: null,
    poolSize: SHARED_SWAP_POOL,
  });
  return targetCardIds.map((id) => pools.get(id) ?? null);
}

/** What a card's replacements read besides its own pool: the same for every card of one deck. */
export async function loadSwapInputs(db: PublicClient, context: RecContext, available: Availability | null) {
  const mainIds = mainDeckIds(context);
  const [standIns, ownedBoost, settings, bracket, deckAffinity, companion, pricing] = await Promise.all([
    loadStandIns(db, available),
    loadOwnedBoost(db, context),
    loadDeckScoringConfig(),
    loadBracketBasics(db),
    loadDeckAffinity(db, mainIds, context.deck.commanders),
    loadCompanion(db, context),
    loadPricing(db, context.store),
  ]);
  return {
    context,
    available,
    mainIds,
    standIns: pricing.ranks(standIns),
    ownedBoost,
    settings,
    bracket,
    deckAffinity,
    companion,
    pricing,
  };
}

export type SwapInputs = Awaited<ReturnType<typeof loadSwapInputs>>;

/** One card's ranking for a deck: its pool, and what is asked of it. */
interface SwapAsk<P> {
  targetCardId: number;
  pool: P;
  /** 'only' mode: the pool everyone gets, for the buy list. */
  open?: P | null;
  limit: number;
  canSwap: (id: number) => boolean;
}

/** What a card's replacements are ranked with, from what the deck read once: everything but the pools. */
async function swapRankOptions(
  db: PublicClient,
  { context, available, mainIds, standIns, ownedBoost, settings, bracket, deckAffinity, companion: deckCompanion }: SwapInputs,
  { targetCardId, pool, open = null, limit, canSwap }: SwapAsk<SwapRankPool>,
) {
  // A shared pool knows no deck, so a companion's condition is applied here, after it.
  const companion = await withCandidateRulesText(
    db,
    deckCompanion,
    [...pool.candidates, ...(open?.candidates ?? [])].map((c) => c.cardId),
  );
  const { scoring, easeFor } = selectDeckScoring(settings, "swap", deckAffinity.ease, mainIds, targetCardId);
  return {
    catalog: bracket.catalog,
    canSwap,
    context,
    limit,
    ownedBoost,
    scoring,
    availability: available,
    standIns,
    excluded: bracketExclusions({ ...bracket, combos: [] }, context.bracket),
    affinity: deckAffinity.affinity,
    learned: scoring.learned,
    month: monthOf(new Date()),
    easeFor,
    companion,
  } satisfies SwapRankOptions;
}

/**
 * One card's replacements ranked for this deck, from its pool and what the deck read once. The pool may be the cached
 * one, shared by every store: it is priced here, on the way to being ranked.
 */
export async function rankServedSwap(db: PublicClient, inputs: SwapInputs, ask: SwapAsk<SwapPool>): Promise<SwapResult> {
  const { pool, open = null } = ask;
  const options = await swapRankOptions(db, inputs, ask);
  const { pricing } = inputs;
  return swapWithRoles(rankSwaps(pricing.pool(pool), { ...options, buyPool: open && pricing.pool(open) }), pool, open);
}

/** The same from pools read for ranking alone: what the suggestions show is still to be filled in. */
export async function rankServedSwapPool(db: PublicClient, inputs: SwapInputs, ask: SwapAsk<SwapRankPool>): Promise<RankedSwaps> {
  const { pool, open = null } = ask;
  const options = await swapRankOptions(db, inputs, ask);
  const { pricing } = inputs;
  return rankSwapPool(pricing.pool(pool), { ...options, buyPool: open && pricing.pool(open) });
}

/**
 * Replacements for one card, computed for this deck alone. The swap route caches through getCachedSwapSuggestions
 * instead, which passes its cached pool as `buyPool`. In 'only' mode the pool is the collection's and the buy list
 * comes from the pool everyone gets.
 */
export async function getSwapSuggestions(
  db: PublicClient,
  {
    context,
    collection = null,
    targetCardId,
    limit = DEFAULT_SWAP_LIMIT,
    buyPool = openSwapPool,
  }: {
    context: RecContext;
    collection?: CollectionCopies | null;
    targetCardId: number;
    limit?: number;
    buyPool?: typeof openSwapPool;
  },
): Promise<SwapResult> {
  const available = await availabilityFor(db, collection);
  const only = available !== null && ownedOnly(context);
  const [pool, open, inputs] = await Promise.all([
    loadSwapPool(db, {
      targetCardId,
      commanderIds: context.deck.commanders,
      includeGameChangers: context.includeGameChangers,
      excludeIds: [...new Set([...context.deck.commanders, ...context.deck.cards.map((c) => c.cardId)])],
      ownedIds: only ? available.poolIds() : null,
      poolSize: SWAP_POOL_SIZE,
    }),
    only ? buyPool(db, targetCardId, context.deck.commanders, context.includeGameChangers) : Promise.resolve(null),
    loadSwapInputs(db, context, available),
  ]);
  if (!pool) throw new NotFoundError(`Card ${targetCardId} is not in the catalog.`);
  const canSwap = await swapGuard(db, context, targetCardId, inputs.bracket);
  return rankServedSwap(db, inputs, { targetCardId, pool, open, limit, canSwap });
}

export async function getCutSuggestions(
  db: PublicClient,
  { context, collection = null, limit = 20 }: { context: RecContext; collection?: CollectionCopies | null; limit?: number },
): Promise<CutResult> {
  const [served, roleTargets, scoring, available, bracket, companion, pricing] = await Promise.all([
    loadServedCuts(db, { commanderIds: context.deck.commanders, mainIds: mainDeckIds(context) }),
    loadRoleTargets(db),
    loadScoringConfig(),
    availabilityFor(db, collection),
    loadBracketBasics(db),
    loadCompanion(db, context),
    loadPricing(db, context.store),
  ]);
  return rankCuts({
    context,
    cards: pricing.ranks(rankCards(served.rows)),
    rates: served.rates,
    roles: served.roles,
    corpus: served.corpus,
    roleTargets,
    scoring,
    availability: available,
    bracketFacts: { ...bracket, combos: served.combos },
    affinity: served.affinity,
    buyLines: cutBuyLines(context, available !== null, commanderRowsOf(context, served.rows)),
    companion,
    limit,
  });
}

/** The commanders' rows among a deck's cards. */
const commanderRowsOf = (context: RecContext, rows: ReadonlyMap<number, CardRow>): CardRow[] =>
  context.deck.commanders.flatMap((id) => rows.get(id) ?? []);

/** Every line the player opened to buying, for a deck with a collection in 'only' mode; null otherwise. */
const cutBuyLines = (context: RecContext, hasCollection: boolean, commanderRows: Iterable<CardRow>): BuyLines | null =>
  hasCollection && ownedOnly(context) ? buyLines(context.buyFor, deckColoursOf(commanderRows)) : null;

/**
 * Cards to add: what decks with this commander run that this deck doesn't, scored by play rate and by the roles the
 * deck is short on. Without enough commander decks, cards widely played in decks of these colors stand in. In 'only'
 * mode the pool is the collection's (the commander's cards and the colours' it holds) and the pool everyone gets is
 * read beside it for the buy list.
 */
export async function getAddSuggestions(
  db: PublicClient,
  {
    context,
    collection = null,
    limitPerCategory = 8,
    excludeCardIds = [],
  }: {
    context: RecContext;
    collection?: CollectionCopies | null;
    limitPerCategory?: number | undefined;
    /** Cards the player passed on: left out of the pool like the deck's own, but not read as part of the deck. */
    excludeCardIds?: readonly number[] | undefined;
  },
): Promise<AddResult> {
  const deckIds = [...new Set([...context.deck.commanders, ...context.deck.cards.map((c) => c.cardId)])];
  const available = await availabilityFor(db, collection);
  const only = available !== null && ownedOnly(context);
  // Lines opened to buying stop at their targets, so a request with any reads Deck stats' inputs in the same round.
  const buying = only && (context.buyFor?.length ?? 0) > 0;
  const mainIds = mainDeckIds(context);
  const scoringPromise = loadDeckScoringConfig();
  const [served, standIns, roleTargets, roleTags, ownedBoost, settings, bracket, statInputs, deckCompanion, pricing] = await Promise.all([
    scoringPromise.then((settings) =>
      loadServedAdds(db, {
        commanderIds: context.deck.commanders,
        mainIds,
        exclude: [...new Set([...deckIds, ...excludeCardIds])],
        allowGameChangers: context.includeGameChangers,
        owned: only ? available.poolIds() : null,
        limit: ADD_POOL_SIZE,
        deckRates: settings.scoring.affinity.addPairGatePlayedMin !== undefined,
      }),
    ),
    loadStandIns(db, available),
    loadRoleTargets(db),
    loadRoleTags(db),
    loadOwnedBoost(db, context),
    scoringPromise,
    loadBracketBasics(db),
    buying ? loadStatInputs(db, context.deck.commanders, []) : Promise.resolve(null),
    loadCompanion(db, context),
    loadPricing(db, context.store),
  ]);
  const { corpus } = served;
  const commanderKey: AddResult["commanderKey"] = {
    id: corpus.keyId as CommanderKeyId | null,
    slug: corpus.slug,
    commanders: context.deck.commanders.flatMap((id) => {
      const row = served.commanderRows.get(id);
      return row ? [pricing.card(toCardSummary(row))] : [];
    }),
    ...commanderKeyCounts(corpus),
  };
  const mode = modeOf(context);
  if (!corpus.available) return { mode, commanderKey, confidence: "none", groups: [] };

  const roles = new Map([...served.deckRoles, ...served.pool.roles]);
  const deckColours = deckColoursOf(served.commanderRows.values());
  // Without Deck stats' inputs (their read failed) every opened line counts as short.
  const lines = !buying
    ? null
    : statInputs
      ? openBuyLines(
          context.buyFor,
          deckColours,
          deckTally(context, served.deckCards, roles, served.commanderRows),
          statTargetsOf(corpus, served.commanderRows.values(), statInputs, bracket, context),
        )
      : buyLines(context.buyFor, deckColours);
  const companion = await withCandidateRulesText(db, deckCompanion, served.pool.rows.keys());
  const { scoring, easeFor } = selectDeckScoring(settings, "add", served.ease, mainIds);
  const { groups, buyList, combos, unpricedSkipped } = rankAdds({
    easeFor,
    canAdd: changeGuard(mainCopies(context), context.deck.commanders, context.bracket, { ...bracket, combos: served.combos }),
    context,
    poolIds: served.poolIds,
    cards: pricing.ranks(rankCards(served.pool.rows)),
    rates: served.pool.rates,
    deckRates: served.deck?.rates ?? null,
    roles,
    corpus,
    roleTargets,
    roleTags,
    ownedBoost,
    scoring,
    availability: available,
    standIns: pricing.ranks(standIns),
    bracketFacts: { ...bracket, combos: served.combos },
    deckCards: pricing.ranks(served.deckCards),
    affinity: served.affinity,
    staples: served.pool.staples,
    buyLines: lines,
    // Cards' ages for the learned ranker v2: the server's clock, not the visitor's.
    month: monthOf(new Date()),
    companion,
    limitPerCategory,
  });
  return {
    mode,
    commanderKey,
    confidence: corpus.confidence,
    groups: groups.map((g) => ({ ...g, suggestions: withRoles(g.suggestions, roles) })),
    ...(buyList ? { buyList: withRoles(buyList, roles) } : {}),
    ...(combos ? { combos: withRoles(combos, roles) } : {}),
    ...(unpricedSkipped !== undefined ? { unpricedSkipped } : {}),
  };
}

/** The same request with nothing said about money. */
function withoutBudget(context: RecContext): RecContext {
  const rest = { ...context };
  delete rest.budget;
  return rest;
}

/**
 * A deck built for the context's commanders and bracket (T063): from the collection's cards with one (owned only, and
 * with `fill: 'value'` unowned cards by value for what it can't fill), from every card without one. The context's main
 * cards are kept. Read by `loadServedBuild` (the pools, then all about their cards), built by `@mtg/core/scoring` `buildDeck`.
 */
export async function getBuild(
  db: PublicClient,
  {
    context,
    collection = null,
    fill = "none",
  }: { context: RecContext; collection?: CollectionCopies | null; fill?: BuildFill | undefined },
): Promise<BuildResult> {
  const available = await availabilityFor(db, collection);
  const mode = available ? "collection" : "allCards";
  // Build's scoring first (cached): whether the mode reads the card grade decides what the round carries (T131).
  const scoringPromise = loadBuildScoringConfig();
  const [served, standIns, roleTargets, roleTags, scoring, bracket, statInputs, pricing] = await Promise.all([
    scoringPromise.then((scoring) =>
      loadServedBuild(db, {
        commanderIds: context.deck.commanders,
        keptIds: mainDeckIds(context),
        tournament: isTournament(context.bracket, context.competitive),
        allowGameChangers: context.includeGameChangers,
        owned: available ? available.poolIds() : null,
        limit: ADD_POOL_SIZE,
        ...(gradedBuild(scoring, mode) ? { grade: true } : {}),
      }),
    ),
    loadStandIns(db, available),
    loadRoleTargets(db),
    loadRoleTags(db),
    scoringPromise,
    loadBracketBasics(db),
    // Deck stats' inputs, so the build meets the check the build page and the journey grade it with.
    loadStatInputs(db, context.deck.commanders, []),
    loadPricing(db, context.store),
  ]);
  const { corpus } = served;
  const statTargets = statInputs ? statTargetsOf(corpus, served.commanderRows.values(), statInputs, bracket, context) : null;
  const commanderKey: BuildResult["commanderKey"] = {
    id: corpus.keyId as CommanderKeyId | null,
    slug: corpus.slug,
    commanders: context.deck.commanders.flatMap((id) => {
      const row = served.commanderRows.get(id);
      return row ? [pricing.card(toCardSummary(row))] : [];
    }),
    ...commanderKeyCounts(corpus),
  };
  /** The card grade's inputs for a round, when its mode reads the grade; null falls back to the mode's scorer. */
  const gradeInputsOf = (source: typeof served, graded: boolean) =>
    graded && scoring.buildLearned
      ? gradeInputsForBuild(source.grade, scoring.buildLearned, corpus.settings.shrinkAlpha)
      : Promise.resolve(null);
  const run = (source: typeof served, gradeInputs: GradeInputsOf | null, unrestricted = false) =>
    buildDeck({
      includeWinPlan: true,
      // The comparison asks what these commanders could reach, whatever it costs: held to the player's budget it would
      // buy nothing at $0 and say so of every bracket.
      context: unrestricted ? withoutBudget(context) : context,
      poolIds: source.poolIds,
      fillIds: source.fillIds,
      cards: pricing.ranks(rankCards(source.cards.rows)),
      rates: source.cards.rates,
      roles: source.cards.roles,
      corpus,
      roleTargets,
      roleTags,
      scoring: unrestricted
        ? {
            ...scoring,
            build: {
              ...scoring.build,
              scorer: {
                allCards: scoring.build.scorer?.collection ?? "learned",
                collection: scoring.build.scorer?.collection ?? "learned",
              },
              grade: { allCards: gradedBuild(scoring, "collection"), collection: gradedBuild(scoring, "collection") },
            },
          }
        : scoring,
      availability: unrestricted ? null : available,
      standIns: unrestricted ? new Map() : pricing.ranks(standIns),
      bracketFacts: { ...bracket, combos: source.combos },
      affinity: source.affinity,
      basics: pricing.ranks(source.basics),
      landEntry: source.landEntry,
      fill,
      staples: source.cards.staples,
      statTargets,
      month: monthOf(new Date()),
      gradeInputs,
    });
  const { winPlan, ...built } = run(served, await gradeInputsOf(served, gradedBuild(scoring, mode)));
  // How the build got to its bracket is for the evaluations.
  delete built.reachedBy;
  let shortfall: BuildResult["shortfall"];
  if (underBracket(built.estimatedBracket, context.bracket, built.bracketSignals, context.competitive)) {
    // Without the collection's limit, scored as the collection's mode is: its scorer, and the grade when it reads it.
    const graded = gradedBuild(scoring, "collection");
    const unrestricted = available
      ? await loadServedBuild(db, {
          commanderIds: context.deck.commanders,
          keptIds: mainDeckIds(context),
          allowGameChangers: context.includeGameChangers,
          owned: null,
          limit: ADD_POOL_SIZE,
          tournament: isTournament(context.bracket, context.competitive),
          ...(graded ? { grade: true } : {}),
        })
      : null;
    const comparison = unrestricted ? run(unrestricted, await gradeInputsOf(unrestricted, graded), true) : null;
    const owned = new Set(available?.poolIds() ?? []);
    const held = new Set(built.groups.flatMap((g) => g.cards.map((c) => c.card.id)));
    const missingIds =
      comparison?.groups.flatMap((g) =>
        g.cards.filter((c) => c.origin !== "kept" && !owned.has(c.card.id) && !held.has(c.card.id)).map((c) => c.card.id),
      ) ?? [];
    const evidence = comparison
      ? comparison.estimatedBracket < context.bracket
        ? "The same search without the collection limit also fell short."
        : missingIds.length
          ? "The unrestricted build reached the target using cards outside the collection."
          : "The unrestricted build reached the target. No missing cards were identified."
      : "The selected cards fell below the target power threshold.";
    const constraints = [
      built.feasibility.open ? `${built.feasibility.open} slots remain open.` : "",
      context.budget ? "A spending limit applied." : "",
      !context.includeGameChangers ? "Game Changers were excluded." : "",
      winPlan?.kind === "none" ? winPlan.reason + "." : "",
    ].filter(Boolean);
    shortfall = {
      unrestricted: comparison?.estimatedBracket ?? null,
      reason: [evidence, ...constraints].join(" "),
      missingIds,
      budgeted: context.budget != null,
      excludesGameChangers: !context.includeGameChangers,
      openSlots: built.feasibility.open,
      winPlan: winPlan?.reason ?? null,
    };
  }
  return {
    mode: modeOf(context),
    commanderKey,
    confidence: corpus.confidence,
    ...built,
    ...(shortfall ? { shortfall } : {}),
    groups: built.groups.map((g) => ({ ...g, cards: withRoles(g.cards, served.cards.roles) })),
    combos: withRoles(built.combos, served.cards.roles),
  };
}

/**
 * Fix's pool (T086): the cards to bring in for each Deck stats line and every main-deck card to take out, scored by
 * the ranking adds and cuts use; `fixPool` then keeps each line's best. One round, and a second only at a bracket that
 * forbids some combos, for those the pool could complete:
 * the deck's play rates come with the commanders' rows, and the deck's combos and card pairs are the ones adds read
 * (cuts read a subset of both). The client pairs the moves itself, so nothing here depends on what the player skipped.
 */
export async function getFix(
  db: PublicClient,
  { context: requested, collection = null }: { context: RecContext; collection?: CollectionCopies | null },
): Promise<FixResult> {
  // The pool holds to the card cap alone (v37): the engine keeps the running spend, so one pool serves the whole round.
  const cardCapUsd = requested.budget?.cardCapUsd;
  const context: RecContext = { ...requested };
  delete context.budget;
  if (cardCapUsd !== undefined) context.budget = { cardCapUsd };
  const mainIds = mainDeckIds(context);
  const deckIds = [...new Set([...context.deck.commanders, ...context.deck.cards.map((c) => c.cardId)])];
  const available = await availabilityFor(db, collection);
  const only = available !== null && ownedOnly(context);
  const [adds, basicLands, standIns, roleTargets, roleTags, settings, bracket, ownedBoost, deckCompanion, pricing] = await Promise.all([
    loadServedAdds(db, {
      commanderIds: context.deck.commanders,
      mainIds,
      exclude: deckIds,
      allowGameChangers: context.includeGameChangers,
      owned: only ? available.poolIds() : null,
      limit: ADD_POOL_SIZE,
      deckRates: true,
    }),
    loadBasicLands(db),
    loadStandIns(db, available),
    loadRoleTargets(db),
    loadRoleTags(db),
    loadDeckScoringConfig(),
    loadBracketBasics(db),
    // In 'first' mode Fix brings an owned card in ahead of an unowned one that scores a little higher, as Add does.
    loadOwnedBoost(db, context),
    loadCompanion(db, context),
    loadPricing(db, context.store),
  ]);
  const { corpus } = adds;
  const scoring = settings.scoring;
  const cuts = adds.deck;
  if (!cuts) throw new Error("Fix's read came back without the deck's play rates.");
  const deckColours = deckColoursOf(adds.commanderRows.values());
  // Fix stops at a line's band by itself, so every opened line counts, whatever the deck holds.
  const lines = only ? buyLines(context.buyFor, deckColours) : null;

  const companion = await withCandidateRulesText(db, deckCompanion, [
    ...adds.pool.rows.keys(),
    ...[...basicLands.values()].map((card) => card.summary.id),
  ]);
  const rejects = companionRejects(companion);

  const deckCards = pricing.ranks(rankCards(cuts.rows));
  const cut = rankCuts({
    context,
    cards: deckCards,
    rates: cuts.rates,
    roles: cuts.roles,
    corpus,
    roleTargets,
    scoring,
    availability: available,
    // Adds' combos hold those one card short too; cuts read the complete ones alone (`cutBracketMarks`).
    bracketFacts: { ...bracket, combos: adds.combos },
    affinity: adds.affinity,
    buyLines: lines,
    companion,
    limit: mainIds.length,
  });

  const roles = new Map([...adds.deckRoles, ...adds.pool.roles]);
  const deckScoring = selectDeckScoring(settings, "fix", adds.ease, mainIds);
  const ranked = corpus.available
    ? rankAdds({
        ...deckScoring,
        month: monthOf(new Date()),
        context,
        poolIds: adds.poolIds,
        cards: pricing.ranks(rankCards(adds.pool.rows)),
        rates: adds.pool.rates,
        roles,
        corpus,
        roleTargets,
        roleTags,
        ownedBoost,
        availability: available,
        standIns: pricing.ranks(standIns),
        bracketFacts: { ...bracket, combos: adds.combos },
        deckCards: pricing.ranks(adds.deckCards),
        affinity: adds.affinity,
        staples: adds.pool.staples,
        buyLines: lines,
        companion,
        limitPerCategory: EVERY_ADD,
      })
    : { groups: [] };

  const owned = (card: RankCard) => {
    const quantity = ownCopies(available, card);
    return quantity > 0 ? { quantity } : null;
  };
  const basicColours = deckColours.length > 0 ? ([...deckColours] as BasicColour[]) : [COLOURLESS];
  const pool = fixPool({
    adds: ranked.groups.flatMap((g) => g.suggestions),
    // A twin standing in fills the roles of the card it stands in for.
    rolesOf: (add: AddSuggestion) =>
      roles.get(add.card.id) ?? (add.owned?.standsInFor ? roles.get(add.owned.standsInFor.id) : undefined) ?? [],
    basics: basicColours.flatMap((colour) => {
      const basic = basicLands.get(colour);
      const card = basic && pricing.rank(basic);
      return card && !rejects(card.summary) ? [{ card, owned: owned(card) }] : [];
    }),
    deck: mainIds.flatMap((id) => {
      const card = deckCards.get(id);
      return card ? [{ card, roles: cuts.roles.get(id) ?? [], owned: owned(card) }] : [];
    }),
    cuts: cut.suggestions,
    playScore: (cardId) => {
      const rates = deckCards.get(cardId)?.isBasicLand ? null : commanderPlayRates(cuts.rates, cardId, corpus);
      return rates?.commanderRate ? commanderCorpusScore(rates.commanderRate, scoring.corpus) : null;
    },
    roleIds: roleTargets.map((t) => t.roleId),
    deckColours,
    buyLines: lines,
    only,
    ownedBoost,
    cardCapUsd: cardCapUsd ?? null,
  });
  const ids = [...pool.deck, ...pool.ins].map((c) => c.card.id);
  if (bracket.catalog && bracket.rules.powerCuts) {
    pool.power = { cuts: bracket.rules.powerCuts, rates: Object.fromEntries(ids.map((id) => [id, bracket.catalog?.get(id)?.rate ?? 0])) };
  }
  pool.extraTurns = [...new Set([...context.deck.commanders, ...ids])].filter((id) => bracket.cards.extraTurns.has(id));
  // Which combos the pool could complete is known only now, so this is a second round: skipped where none is forbidden.
  const reachable = forbidsCombos(context.bracket, bracket.rules) ? await loadDeckCombos(db, ids, context.deck.commanders) : [];
  pool.forbidden = reachable
    .filter((c) => !c.templateNames.length && overBracket(c, context.bracket, bracket.rules))
    .map((c) => c.pieces.map((id) => id as CardId));
  return {
    mode: modeOf(context),
    confidence: corpus.confidence,
    pool,
    illegalIds: fixIllegalIds(cut.suggestions),
  };
}
export function mainCopies(context: RecContext) {
  return context.deck.cards.flatMap((c) => (c.section === "main" ? Array<number>(c.quantity).fill(c.cardId) : []));
}
export async function swapGuard(
  db: PublicClient,
  context: RecContext,
  targetCardId: number,
  bracket: Awaited<ReturnType<typeof loadBracketBasics>>,
  /**
   * The whole deck's combos, one card short included, when already read for several cards. What is one card short of the
   * deck without the target is one short of the whole deck or completes one of its combos, so they ban the same cards.
   */
  deckCombos?: readonly ComboFacts[],
) {
  const main = mainCopies(context);
  const rest = [...main];
  const at = rest.indexOf(targetCardId);
  if (at >= 0) rest.splice(at, 1);
  const combos = deckCombos ?? (await loadDeckCombos(db, rest, context.deck.commanders, true));
  return changeGuard(main, context.deck.commanders, context.bracket, { ...bracket, combos }, targetCardId);
}
