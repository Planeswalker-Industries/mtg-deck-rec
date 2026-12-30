import { loadPowerCatalog } from "./brackets";
import { forCommanders, type ComboFacts } from "@mtg/core/commander";
import type { CardId, CardSummary, SwapMatch, TagId, TagMatch, TagRef } from "@mtg/core/contract";
import {
  BASIC_LAND_NAMES,
  bracketBandArray,
  cardPrior,
  commanderCardCounts,
  commanderShare,
  derivedPairRowSums,
  identityBaselineDecks,
  mergeGradePayloads,
  parseGradePayload,
  partnerRowSums,
  pmiIndex,
  servedCardRates,
  type AffinityInput,
  type BasicColour,
  type BuildAffinity,
  type GradePayload,
  type LandEntry,
  type RankCard,
  type RowSums,
  type SwapPool,
  type SwapPoolCandidate,
  type SwapRankCandidate,
  type SwapRankCard,
  type SwapRankPool,
} from "@mtg/core/scoring";
import { inBatches } from "../in-batches";
import { fetchCardsById, priceOf, pricesCheckedAt, rankCardOf, toCardSummary, withPriceCheck, type CardRow } from "./cards";
import { loadCommanderCorpus, loadIdentityMonths, type CardCorpus, type CommanderCorpus } from "./corpus";
import type { Database } from "./database.types";
import { loadScoringConfig } from "./scoring-config";
import { NO_SUCH_FUNCTION, type PublicClient } from "./supabase";

/**
 * The recommendation reads. Every read a request makes goes out at once, but for what only a first read's answer can
 * name: the cards of Build's pools, and Swap's winners. The database functions take the deck's commander ids and work
 * out the rest themselves, and each card comes back as one serving_card row (the card, its stored counts for those
 * commanders, its baseline and its roles), which becomes the CardRow and CardCorpus the ranking in recs.ts reads. Keep
 * `next/cache` out of this file, so scripts can run it outside Next.js.
 */

type ServingCard = Database["public"]["CompositeTypes"]["serving_card"];

/**
 * PostgREST's row cap (`[api] max_rows`, 1000 locally and hosted). A deck's card roles page by it: an analysis takes
 * up to MAX_DECK_ENTRIES cards at up to four tracked roles each, which can fill a page.
 */
const CARD_ROLE_PAGE_ROWS = 1000;

/** serving_swap_candidates' rung numbers as the contract names them (T088). */
const SWAP_MATCH_BY_RUNG: Readonly<Record<number, SwapMatch>> = { 1: "tags", 2: "role", 3: "slot" };

/** The same, by match. */
const RUNG_BY_SWAP_MATCH: Readonly<Record<SwapMatch, number>> = { tags: 1, role: 2, slot: 3 };

/** One tag match as serving_swap_candidates returns it, by tag id. */
interface RawMatch {
  targetTagId: string;
  candidateTagId: string;
  viaTagId: string | null;
  distance: number;
}

/** Which pool a serving_add_pool row came from (see that function). */
type PoolKind = "commander" | "partners" | "baseline";

/** A serving_card as the CardRow fetchCardsById gives: the same columns, the price date applied the same way. */
function cardRowOf(card: ServingCard, checkedAt: string | null): CardRow {
  return withPriceCheck(
    {
      id: card.card_id ?? 0,
      oracle_id: card.oracle_id ?? "",
      name: card.name ?? "",
      slug: card.slug ?? "",
      mana_value: card.mana_value ?? 0,
      mana_cost: card.mana_cost,
      type_line: card.type_line ?? "",
      color_identity: card.color_identity ?? 0,
      images: card.images,
      game_changer: card.game_changer ?? false,
      released_at: card.released_at,
      reference_price_usd: card.reference_price_usd,
      reference_price_finish: card.reference_price_finish,
      prices_as_of: card.prices_as_of,
      legal_commander: card.legal_commander ?? "",
      can_be_commander: card.can_be_commander ?? false,
      partner_kind: card.partner_kind,
      partner_qualifier: card.partner_qualifier,
      copy_limit: card.copy_limit,
      is_basic_land: card.is_basic_land ?? false,
      artist: card.artist,
      keywords: card.keywords,
      produced_mana: card.produced_mana,
      fetchable_mana: card.fetchable_mana,
      fetchable_basic_only: card.fetchable_basic_only ?? false,
      layout: card.layout,
    },
    checkedAt,
  );
}

/** What a card's play rates are worked out from. */
type CardCounts = Pick<
  ServingCard,
  | "color_identity"
  | "release_month"
  | "baseline_rate"
  | "baseline_decks_with"
  | "baseline_eligible_decks"
  | "decks_with"
  | "commander_decks"
  | "partner_decks_with"
  | "partner_too_early"
  | "prior_rate"
  | "prior_decks"
  | "edhrec_floor"
  | "edhrec_decks"
  | "own_decks_with"
  | "own_too_early"
  | "band_decks_with"
  | "global_band_decks_with"
>;

/** The row sums behind a card with no stored counts: a derived pair's (T070), or a pair no key knows. */
function unstoredRowSums(card: CardCounts, weight: number): RowSums {
  const partners = { decksWith: card.partner_decks_with ?? 0, tooEarly: card.partner_too_early ?? 0 };
  if (card.own_decks_with !== null && card.own_too_early !== null) {
    return derivedPairRowSums({ decksWith: card.own_decks_with, tooEarly: card.own_too_early }, [partners], weight);
  }
  return partnerRowSums([partners], weight);
}

/**
 * A card's play rates under these commanders: its stored counts where a source deck ran it; for a derived pair its own
 * key's counts and its partners' totals, or for a pair no key knows its partners' totals at their weight; counts from
 * the commander's deck months where nothing ran it. Shrunk toward the commander's EDHREC page when it has one (T061)
 * and the live baseline otherwise. With them, the card's band counts (T114: the set's, null for a derived pair, and
 * the corpus's) and its first-printing month, for learned ranker v2.
 */
function cardCorpusOf(card: CardCounts, corpus: CommanderCorpus, identityMonths: ReadonlyMap<number, Record<string, number>>): CardCorpus {
  const facts = { identity: card.color_identity ?? 0, releaseMonth: card.release_month };
  const baseline = {
    rate: card.baseline_rate ?? 0,
    decksWith: card.baseline_decks_with ?? 0,
    // Cards no deck runs have no baseline row; count the decks that could have run them from the identity histograms.
    eligibleDecks: card.baseline_eligible_decks ?? identityBaselineDecks(identityMonths, facts),
  };
  const counts =
    card.decks_with !== null && card.commander_decks !== null
      ? { decksWith: card.decks_with, commanderDecks: card.commander_decks }
      : commanderCardCounts(corpus.sources, facts, unstoredRowSums(card, corpus.settings.partnerPoolWeight));
  const page = card.edhrec_decks !== null && card.edhrec_floor !== null ? { deckCount: card.edhrec_decks, floor: card.edhrec_floor } : null;
  const listing =
    card.prior_rate !== null && card.prior_decks !== null ? { rate: card.prior_rate, potentialDecks: card.prior_decks } : null;
  const prior = cardPrior(page, listing, baseline.rate, corpus.settings);
  return {
    ...servedCardRates(counts, baseline, corpus.settings, corpus.borrowedDeckCount > 0, prior),
    bandDecksWith: bracketBandArray(card.band_decks_with),
    globalBandDecksWith: bracketBandArray(card.global_band_decks_with),
    releaseMonth: card.release_month,
  };
}

/** Card rows, play rates (none until the corpus exists) and roles for a set of serving_card rows. */
export interface ServedCards {
  rows: Map<number, CardRow>;
  rates: Map<number, CardCorpus>;
  roles: Map<number, string[]>;
  /** Each card's global staple score (card_stats), for Add and Build's staple component (T083). */
  staples: Map<number, number>;
}

function servedCards(
  cards: readonly ServingCard[],
  corpus: CommanderCorpus,
  identityMonths: ReadonlyMap<number, Record<string, number>>,
  checkedAt: string | null,
): ServedCards {
  const rows = new Map<number, CardRow>();
  const rates = new Map<number, CardCorpus>();
  const roles = new Map<number, string[]>();
  const staples = new Map<number, number>();
  for (const card of cards) {
    if (card.card_id === null) continue;
    rows.set(card.card_id, cardRowOf(card, checkedAt));
    roles.set(card.card_id, (card.role_ids ?? []) as string[]);
    staples.set(card.card_id, card.staple_score ?? 0);
    if (corpus.available) rates.set(card.card_id, cardCorpusOf(card, corpus, identityMonths));
  }
  return { rows, rates, roles, staples };
}

const asCards = (data: unknown) => (data ?? []) as ServingCard[];

type ComboRow = Database["public"]["Functions"]["serving_deck_combos"]["Returns"][number];

/** How many combo rows a read asks for: under PostgREST's row cap, complete combos first. */
export const COMBO_ROW_LIMIT = 600;

/** Combo rows as the bracket rules and the combo group read them, for the deck of these commanders. */
function comboFactsOf(rows: readonly Omit<ComboRow, "card">[], commanderIds: readonly number[]): ComboFacts[] {
  const commanders = new Set(commanderIds);
  return rows.map((r) =>
    forCommanders(
      {
        variantId: r.variant_id,
        pieces: r.pieces,
        minBracket: r.min_bracket,
        results: r.results,
        contextualResults: r.contextual_results,
        templateNames: r.template_names,
        notableSetup: r.notable_setup,
        missing: r.missing ?? null,
      },
      commanders,
    ),
  );
}

/** The deck's combos as the bracket rules and the combo group read them, and the missing pieces' serving_cards. */
function combosOf(rows: readonly ComboRow[], commanderIds: readonly number[]): { combos: ComboFacts[]; missingCards: ServingCard[] } {
  return {
    combos: comboFactsOf(rows, commanderIds),
    missingCards: rows.flatMap((r) => (r.missing !== null && r.card?.card_id ? [r.card] : [])),
  };
}

/** The deck's combos from Commander Spellbook (T060): complete ones, and with `near` those one named card short. */
function deckCombosRead(
  db: PublicClient,
  input: {
    cardIds: readonly number[];
    commanderIds: readonly number[];
    exclude?: readonly number[];
    allowGameChangers?: boolean;
    near: boolean;
  },
) {
  return db.rpc("serving_deck_combos", {
    p_card_ids: [...input.cardIds],
    p_commander_ids: [...input.commanderIds],
    p_exclude: [...(input.exclude ?? [])],
    p_allow_game_changers: input.allowGameChangers ?? true,
    p_near: input.near,
    p_limit: COMBO_ROW_LIMIT,
  });
}

/** `serving_deck_affinity`'s value: pair rows as [cardA, cardB, lift], card weights as [card, rate, keyDecks]. */
interface AffinityValue {
  own?: [number, number, number][];
  global?: [number, number, number][];
  cards?: [number, number, number][];
  neighbours?: ServingCard[];
  ease?: unknown;
}

/**
 * Card pairs for a deck (T064): the pairs touching its cards, their weights and, with `neighbours` (null: the configured
 * number), the cards its pairs point to most, as serving_cards.
 */
function deckAffinityRead(
  db: PublicClient,
  input: {
    cardIds: readonly number[];
    commanderIds: readonly number[];
    exclude?: readonly number[];
    allowGameChangers?: boolean;
    neighbours: number | null;
  },
) {
  return db.rpc("serving_deck_affinity", {
    p_commander_ids: [...input.commanderIds],
    p_card_ids: [...input.cardIds],
    p_exclude: [...(input.exclude ?? [])],
    p_allow_game_changers: input.allowGameChangers ?? true,
    ...(input.neighbours === null ? {} : { p_neighbours: input.neighbours }),
  });
}

function affinityOf(data: unknown): { affinity: AffinityInput; neighbourCards: ServingCard[]; ease: unknown } {
  const value = (data ?? {}) as AffinityValue;
  const neighbourCards = (value.neighbours ?? []).filter((c) => c.card_id !== null);
  return {
    affinity: {
      lifts: { own: pmiIndex(value.own ?? []), global: pmiIndex(value.global ?? []) },
      weights: new Map((value.cards ?? []).map(([card, rate, keyDecks]) => [card, { rate, keyDecks }])),
      neighbours: neighbourCards.flatMap((c) => (c.card_id === null ? [] : [c.card_id])),
    },
    neighbourCards,
    ease: value.ease,
  };
}

/** Card pairs for a swap's deck (no neighbours: a swap's pool is the target's substitutes). */
export async function loadDeckAffinity(
  db: PublicClient,
  cardIds: readonly number[],
  commanderIds: readonly number[],
): Promise<{ affinity: AffinityInput; ease: unknown }> {
  const { data, error } = await deckAffinityRead(db, { cardIds, commanderIds, neighbours: 0 });
  if (error) throw new Error(`Loading card pairs failed: ${error.message}`);
  const { affinity, ease } = affinityOf(data);
  return { affinity, ease };
}

/** The deck's complete combos, for deck analysis. */
export async function loadDeckCombos(
  db: PublicClient,
  cardIds: readonly number[],
  commanderIds: readonly number[],
  near = false,
): Promise<ComboFacts[]> {
  const { data, error } = await deckCombosRead(db, { cardIds, commanderIds, near });
  if (error) throw new Error(`Loading the deck's combos failed: ${error.message}`);
  return combosOf(data ?? [], commanderIds).combos;
}

/**
 * What add suggestions need, read in one round: the commanders, the pool and its cards, the deck's roles. With `owned`
 * (a collection in 'only' mode), the collection's pool (the commander's cards and the colours' it holds) and, beside
 * it, the pool everyone gets, for the buy list.
 */
export interface ServedAdds {
  corpus: CommanderCorpus;
  commanderRows: Map<number, CardRow>;
  /** The pool's card ids, best first. */
  poolIds: number[];
  /** The pool's cards, and the cards that would complete one of `combos`. */
  pool: ServedCards;
  deckRoles: Map<number, string[]>;
  /** The deck's complete combos and those one named card short (T060). */
  combos: ComboFacts[];
  /** The deck's main cards, for its curve (T062). */
  deckCards: Map<number, RankCard>;
  /** Card pairs for the deck (T064); the cards they point to are in `pool`. */
  affinity: AffinityInput;
  /** Optional EASE model rows from the same affinity read. */
  ease: unknown;
  /**
   * With `deckRates`: the deck's main cards and its commanders with their play rates and roles, as cuts read them
   * (`loadServedCuts`). Fix scores the deck's cards from this, in the round adds already make. Null otherwise.
   */
  deck: ServedCards | null;
}

export async function loadServedAdds(
  db: PublicClient,
  input: {
    commanderIds: readonly number[];
    mainIds: readonly number[];
    exclude: readonly number[];
    allowGameChangers: boolean;
    owned: readonly number[] | null;
    limit: number;
    /** Also read the main cards' play rates, in the call that reads the commanders (Fix). */
    deckRates?: boolean;
  },
): Promise<ServedAdds> {
  const commanderIds = [...input.commanderIds];
  const pool = (owned: readonly number[] | null) =>
    db.rpc("serving_add_pool", {
      p_commander_ids: commanderIds,
      p_exclude: [...input.exclude],
      p_allow_game_changers: input.allowGameChangers,
      p_limit: input.limit,
      p_mode: "adds",
      ...(owned ? { p_owned: [...owned] } : {}),
    });
  const [
    poolResult,
    openResult,
    combosResult,
    affinityResult,
    corpus,
    deckRolesResult,
    deckRows,
    commandersResult,
    identityMonths,
    checkedAt,
  ] = await Promise.all([
    pool(input.owned),
    input.owned ? pool(null) : Promise.resolve(null),
    deckCombosRead(db, {
      cardIds: input.mainIds,
      commanderIds,
      exclude: input.exclude,
      allowGameChangers: input.allowGameChangers,
      near: true,
    }),
    deckAffinityRead(db, {
      cardIds: input.mainIds,
      commanderIds,
      exclude: input.exclude,
      allowGameChangers: input.allowGameChangers,
      neighbours: null,
    }),
    loadCommanderCorpus(db, commanderIds),
    input.mainIds.length > 0
      ? db
          .from("card_roles")
          .select("card_id, role_id")
          .in("card_id", [...input.mainIds])
      : Promise.resolve({ data: [] as { card_id: number; role_id: string }[], error: null }),
    fetchCardsById(db, input.mainIds),
    db.rpc("serving_cards", {
      p_commander_ids: commanderIds,
      p_card_ids: input.deckRates ? [...commanderIds, ...input.mainIds] : commanderIds,
    }),
    loadIdentityMonths(db),
    pricesCheckedAt(db),
  ]);
  if (poolResult.error) throw new Error(`Loading the add pool failed: ${poolResult.error.message}`);
  if (openResult?.error) throw new Error(`Loading the add pool failed: ${openResult.error.message}`);
  if (combosResult.error) throw new Error(`Loading the deck's combos failed: ${combosResult.error.message}`);
  const { combos, missingCards } = combosOf(combosResult.data ?? [], input.commanderIds);
  if (affinityResult.error) throw new Error(`Loading card pairs failed: ${affinityResult.error.message}`);
  const { affinity, neighbourCards, ease } = affinityOf(affinityResult.data);
  if (deckRolesResult.error) throw new Error(`Loading card roles failed: ${deckRolesResult.error.message}`);
  if (commandersResult.error) throw new Error(`Loading commanders failed: ${commandersResult.error.message}`);

  // One pool for a commander set the precompute scored; both for a pair no key knows, which picks here with the rule
  // the old path used per request. A collection's pool keeps the colours' cards too, after the chosen pool's.
  const useCommander = commanderShare(corpus.effectiveDeckCount, corpus.settings) > 0;
  const chosenCards = (rows: readonly { pool: string; position: number; card: ServingCard }[], withBaseline: boolean) => {
    const kinds = new Set(rows.map((r) => r.pool as PoolKind));
    const chosen: PoolKind = kinds.has("commander") ? "commander" : kinds.has("partners") && useCommander ? "partners" : "baseline";
    const order = (kind: PoolKind) =>
      rows
        .filter((r) => r.pool === kind)
        .sort((a, b) => a.position - b.position)
        .map((r) => r.card);
    return withBaseline && chosen !== "baseline" ? [...order(chosen), ...order("baseline")] : order(chosen);
  };
  const seen = new Set<number>();
  const poolCards = [...chosenCards(poolResult.data ?? [], input.owned !== null), ...chosenCards(openResult?.data ?? [], false)].filter(
    (c) => c.card_id !== null && !seen.has(c.card_id) && seen.add(c.card_id),
  );

  const deckRoles = new Map<number, string[]>();
  for (const { card_id, role_id } of deckRolesResult.data ?? []) deckRoles.set(card_id, [...(deckRoles.get(card_id) ?? []), role_id]);
  const commandersAndDeck = servedCards(asCards(commandersResult.data), corpus, identityMonths, checkedAt);
  return {
    corpus,
    commanderRows: new Map([...commandersAndDeck.rows].filter(([id]) => commanderIds.includes(id))),
    deck: input.deckRates ? commandersAndDeck : null,
    poolIds: poolCards.flatMap((c) => (c.card_id === null ? [] : [c.card_id])),
    pool: servedCards(
      [...poolCards, ...[...missingCards, ...neighbourCards].filter((c) => !seen.has(c.card_id ?? 0))],
      corpus,
      identityMonths,
      checkedAt,
    ),
    deckRoles,
    combos,
    deckCards: new Map([...deckRows].map(([id, row]) => [id, rankCardOf(row)])),
    affinity,
    ease,
  };
}

/** What a build reads: the pools it picks from, everything that depends on their cards, and the commanders' corpus. */
export interface ServedBuild {
  corpus: CommanderCorpus;
  commanderRows: Map<number, CardRow>;
  /** The pool the build picks from (the collection's with one), best first. */
  poolIds: number[];
  /** Everyone's pool, for the value fill (with a collection only). */
  fillIds: number[];
  /** Rows for both pools, the kept cards, the combos' missing pieces and the basic lands. */
  cards: ServedCards;
  combos: ComboFacts[];
  affinity: BuildAffinity;
  basics: Map<BasicColour, RankCard>;
  /** Which of the pool's and the deck's lands enter tapped, always or maybe (Tagger). */
  landEntry: LandEntry;
  /**
   * The card grade's inputs for every card the build may place, when the load asked for them; the Error when
   * they came back unusable, so Build falls back to the mode's scorer with one ticket rather than failing.
   */
  grade: GradePayload | Error | null;
}

/** A pool row as `serving_build_part` gives it. */
interface BuildPoolRow {
  pool: PoolKind;
  position: number;
  card: ServingCard;
}

/** What a build reads about its pools' and its deck's cards. */
interface BuildParts {
  own?: [number, number, number][];
  global?: [number, number, number][];
  cards?: [number, number, number][];
  combos?: Omit<ComboRow, "card">[];
  missing?: ServingCard[];
  basics?: ServingCard[];
  /** Lands that always enter tapped, and lands that may. */
  tapped?: number[];
  mayTap?: number[];
}

/** `serving_build_pool`'s value: the pools and the parts in one, with `serving_grade_inputs` over their cards (`p_grade`). */
interface BuildPoolValue extends BuildParts {
  pool?: (BuildPoolRow & { part: "own" | "open" })[];
  grade?: unknown;
}

/** The pools of a build; `whole` holds the rest of it on a database without `serving_build_part` yet. */
interface BuildPools {
  own: BuildPoolRow[];
  open: BuildPoolRow[];
  whole: BuildPoolValue | null;
}

interface BuildReadInput {
  commanderIds: readonly number[];
  keptIds: readonly number[];
  tournament?: boolean;
  allowGameChangers: boolean;
  owned: readonly number[] | null;
  limit: number;
  /** Also read the card grade's inputs, for a build scored by a v5 row. */
  grade?: boolean;
}

/** A grade payload as read, or the Error that parsing it threw: a malformed payload never fails the build. */
function readGradePayload(raw: unknown): GradePayload | Error {
  try {
    return parseGradePayload(raw);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/**
 * The grade's inputs for these cards. A query that fails throws, as every other part of a build's read does: the browser
 * tries again, where a build without the grade would be another deck.
 */
async function loadGradePayload(
  db: PublicClient,
  commanderIds: readonly number[],
  cardIds: readonly number[],
): Promise<GradePayload | Error> {
  const { data, error } = await db.rpc("serving_grade_inputs", { p_commander_ids: [...commanderIds], p_card_ids: [...cardIds] });
  if (error) throw new Error(`Loading the grade inputs failed: ${error.message}`);
  return readGradePayload(data);
}

/** Two reads' payloads as one; null when a build has none, and the Error when either is unusable or another pass wrote it. */
function joinGrades(a: GradePayload | Error | null, b: GradePayload | Error | null): GradePayload | Error | null {
  if (!a || !b) return a;
  if (a instanceof Error) return a;
  if (b instanceof Error) return b;
  if (a.state?.stamp !== b.state?.stamp) return new Error("a grade pass finished between the build's two grade reads");
  return mergeGradePayloads(a, b);
}

const buildExclude = (input: BuildReadInput) => [...new Set([...input.commanderIds, ...input.keptIds])];

/** The pools a build picks from: the collection's and everyone's side by side, or everyone's alone. */
async function loadBuildPools(db: PublicClient, input: BuildReadInput): Promise<BuildPools> {
  const asked = {
    p_commander_ids: [...input.commanderIds],
    p_exclude: buildExclude(input),
    p_allow_game_changers: input.allowGameChangers,
    p_limit: input.limit,
  };
  const pool = (owned: readonly number[] | null) =>
    db.rpc("serving_build_part", { p_part: "pool", ...asked, ...(owned ? { p_owned: [...owned] } : {}) });
  const [own, open] = await Promise.all([pool(input.owned), input.owned ? pool(null) : null]);
  if (own.error?.code === NO_SUCH_FUNCTION) {
    const { data, error } = await db.rpc("serving_build_pool", {
      ...asked,
      p_card_ids: [...input.keptIds],
      p_basic_names: Object.values(BASIC_LAND_NAMES),
      ...(input.owned ? { p_owned: [...input.owned] } : {}),
      ...(input.grade ? { p_grade: true } : {}),
    });
    if (error) throw new Error(`Loading the build pool failed: ${error.message}`);
    const whole = (data ?? {}) as unknown as BuildPoolValue;
    const of = (part: "own" | "open") => (whole.pool ?? []).filter((r) => r.part === part);
    return { own: of("own"), open: of("open"), whole };
  }
  const failed = own.error ?? open?.error;
  if (failed) throw new Error(`Loading the build pool failed: ${failed.message}`);
  const rowsOf = (data: unknown) => (data as { pool: BuildPoolRow[] } | null)?.pool ?? [];
  return { own: rowsOf(own.data), open: rowsOf(open?.data), whole: null };
}

/**
 * What a build reads about its cards once the pools name them: pairs, combos, weights and land facts, and the grade's
 * inputs when asked for, each a query of its own, sent together so their waits overlap. The combos' missing pieces, which
 * Build may add too, get their grade inputs as soon as the combos are known.
 */
async function loadBuildParts(
  db: PublicClient,
  input: BuildReadInput,
  pools: BuildPools,
): Promise<{ parts: BuildParts; grade: GradePayload | Error | null }> {
  const { whole } = pools;
  if (whole) return { parts: whole, grade: input.grade && whole.grade !== undefined ? readGradePayload(whole.grade) : null };
  const commanderIds = [...input.commanderIds];
  const cardIds = [...new Set([...[...pools.own, ...pools.open].flatMap((r) => r.card.card_id ?? []), ...input.keptIds])];
  const part = async (
    name: "pairs" | "combos" | "cards",
    more: { p_exclude?: number[]; p_allow_game_changers?: boolean; p_basic_names?: string[] } = {},
  ) => {
    const { data, error } = await db.rpc("serving_build_part", {
      p_part: name,
      p_commander_ids: commanderIds,
      p_card_ids: cardIds,
      ...more,
    });
    if (error) throw new Error(`Loading the build's ${name} failed: ${error.message}`);
    return (data ?? {}) as unknown as BuildParts;
  };
  const [pairs, [combos, missingGrade], cards, grade] = await Promise.all([
    part("pairs"),
    part("combos", { p_exclude: buildExclude(input), p_allow_game_changers: input.allowGameChangers }).then(async (found) => {
      const missingIds = (found.missing ?? []).flatMap((c) => c.card_id ?? []);
      return [found, input.grade && missingIds.length > 0 ? await loadGradePayload(db, commanderIds, missingIds) : null] as const;
    }),
    part("cards", { p_basic_names: Object.values(BASIC_LAND_NAMES) }),
    input.grade ? loadGradePayload(db, commanderIds, cardIds) : null,
  ]);
  return { parts: { ...pairs, ...combos, ...cards }, grade: joinGrades(grade, missingGrade) };
}

/** The cards tournament decks play that the commander's pool lacks, with their combos and those pieces' pairs. */
interface TournamentExtras {
  cards: ServingCard[];
  combos: ComboFacts[];
  /** The commander's pairs touching the extra combo pieces, as [cardA, cardB, lift]. */
  own: [number, number, number][];
  grade: GradePayload | Error | null;
}

async function loadTournamentExtras(db: PublicClient, input: BuildReadInput, poolIds: readonly number[]): Promise<TournamentExtras | null> {
  const commanderIds = [...input.commanderIds];
  const catalog = await loadPowerCatalog(db);
  const mask = commanderIds.reduce((bits, id) => bits | (catalog.get(id)?.identity ?? 0), 0);
  const skip = new Set(buildExclude(input));
  const ids = [...catalog]
    .filter(
      ([id, c]) =>
        !skip.has(id) && c.legal && !c.land && c.rate > 0 && !(c.identity & ~mask) && (input.allowGameChangers || !c.gameChanger),
    )
    .sort(([a, x], [b, y]) => y.rate - x.rate || a - b)
    .slice(0, input.limit)
    .map(([id]) => id);
  const known = new Set(poolIds);
  const extra = ids.filter((id) => !known.has(id));
  if (extra.length === 0) return null;
  const [cards, combos, grade] = await Promise.all([
    db.rpc("serving_cards", { p_commander_ids: commanderIds, p_card_ids: extra }),
    loadDeckCombos(db, [...input.keptIds, ...poolIds, ...extra], commanderIds),
    input.grade ? loadGradePayload(db, commanderIds, extra) : null,
  ]);
  if (cards.error) throw new Error(cards.error.message);
  // The build's own pairs cover only its pool: a combo with an extra card as a piece needs that card's pairs too, or
  // Build reads it as unplayed with the commander. Only those pieces, in one more read.
  const extraSet = new Set(extra);
  const pieces = [...new Set(combos.flatMap((c) => (c.pieces.some((id) => extraSet.has(id)) ? c.pieces : [])))];
  let own: [number, number, number][] = [];
  if (pieces.length) {
    const pairs = await deckAffinityRead(db, { cardIds: pieces, commanderIds, neighbours: 0 });
    if (pairs.error) throw new Error(`Loading the extra combo pieces' pairs failed: ${pairs.error.message}`);
    own = (pairs.data as AffinityValue | null)?.own ?? [];
  }
  return { cards: asCards(cards.data), combos, own, grade };
}

/**
 * A build's read, in two rounds: the pools first, for what the rest is read about are their cards; then everything
 * else at the same moment. One query for all of it waited on the disk for each part in turn, past the 3 s a visitor's
 * query may take when a commander hadn't been read lately.
 */
export async function loadServedBuild(db: PublicClient, input: BuildReadInput): Promise<ServedBuild> {
  const commanderIds = [...input.commanderIds];
  const [pools, keptResult, corpus, identityMonths, checkedAt] = await Promise.all([
    loadBuildPools(db, input),
    db.rpc("serving_cards", { p_commander_ids: commanderIds, p_card_ids: [...commanderIds, ...input.keptIds] }),
    loadCommanderCorpus(db, commanderIds),
    loadIdentityMonths(db),
    pricesCheckedAt(db),
  ]);
  if (keptResult.error) throw new Error(`Loading the deck's cards failed: ${keptResult.error.message}`);

  // The same pool choice as adds: the commander's pool, a pair's partners while their decks count, the colours' otherwise.
  const useCommander = commanderShare(corpus.effectiveDeckCount, corpus.settings) > 0;
  const order = (part: "own" | "open") => {
    const mine = pools[part].filter((r) => r.card.card_id !== null);
    const kinds = new Set(mine.map((r) => r.pool));
    const chosen: PoolKind = kinds.has("commander") ? "commander" : kinds.has("partners") && useCommander ? "partners" : "baseline";
    const of = (kind: PoolKind) =>
      mine
        .filter((r) => r.pool === kind)
        .sort((a, b) => a.position - b.position)
        .map((r) => r.card);
    // A collection's pool keeps the colours' cards too, after the chosen pool's.
    return input.owned && part === "own" && chosen !== "baseline" ? [...of(chosen), ...of("baseline")] : of(chosen);
  };
  const poolCards = order("own");
  const [{ parts: value, grade }, extras] = await Promise.all([
    loadBuildParts(db, input, pools),
    input.tournament && !input.owned
      ? loadTournamentExtras(
          db,
          input,
          poolCards.flatMap((c) => c.card_id ?? []),
        )
      : null,
  ]);
  const ownCards = [...poolCards, ...(extras?.cards ?? [])];
  const openCards = input.owned ? order("open") : [];
  const idsOf = (cards: readonly ServingCard[]) => [...new Set(cards.flatMap((c) => (c.card_id === null ? [] : [c.card_id])))];
  const basicCards = value.basics ?? [];
  const cards = servedCards(
    [...ownCards, ...openCards, ...(value.missing ?? []), ...basicCards, ...asCards(keptResult.data)],
    corpus,
    identityMonths,
    checkedAt,
  );
  const basicByName = new Map(Object.entries(BASIC_LAND_NAMES).map(([colour, name]) => [name, colour as BasicColour]));
  const basics = new Map<BasicColour, RankCard>();
  for (const c of basicCards) {
    const colour = basicByName.get(c.name ?? "");
    const row = c.card_id === null ? undefined : cards.rows.get(c.card_id);
    if (colour && row) basics.set(colour, rankCardOf(row));
  }
  return {
    corpus,
    commanderRows: servedCards(
      asCards(keptResult.data).filter((c) => commanderIds.includes(c.card_id ?? 0)),
      corpus,
      identityMonths,
      checkedAt,
    ).rows,
    poolIds: idsOf(ownCards),
    fillIds: idsOf(openCards),
    cards,
    combos: [
      ...new Map([...comboFactsOf(value.combos ?? [], commanderIds), ...(extras?.combos ?? [])].map((c) => [c.variantId, c])).values(),
    ],
    affinity: {
      lifts: { own: pmiIndex([...(value.own ?? []), ...(extras?.own ?? [])]), global: pmiIndex(value.global ?? []) },
      weights: new Map((value.cards ?? []).map(([card, rate, keyDecks]) => [card, { rate, keyDecks }])),
    },
    basics,
    landEntry: { tapped: new Set(value.tapped ?? []), mayTap: new Set(value.mayTap ?? []) },
    grade: joinGrades(grade, extras?.grade ?? null),
  };
}

/**
 * What cut suggestions need, read in one round: the deck's cards with their play rates and roles. The card pairs are
 * read only while `scoring.affinity.lowAffinityCuts` is on, the one cut rule that uses them; `affinity` is null
 * otherwise. The switch comes from the per-instance settings cache, inside the round.
 */
export async function loadServedCuts(
  db: PublicClient,
  input: { commanderIds: readonly number[]; mainIds: readonly number[] },
): Promise<ServedCards & { corpus: CommanderCorpus; combos: ComboFacts[]; affinity: AffinityInput | null }> {
  const commanderIds = [...input.commanderIds];
  const [cardsResult, combosResult, affinityResult, corpus, identityMonths, checkedAt] = await Promise.all([
    db.rpc("serving_cards", { p_commander_ids: commanderIds, p_card_ids: [...input.mainIds, ...commanderIds] }),
    deckCombosRead(db, { cardIds: input.mainIds, commanderIds, near: false }),
    loadScoringConfig().then((scoring) =>
      scoring.affinity.lowAffinityCuts ? deckAffinityRead(db, { cardIds: input.mainIds, commanderIds, neighbours: 0 }) : null,
    ),
    loadCommanderCorpus(db, commanderIds),
    loadIdentityMonths(db),
    pricesCheckedAt(db),
  ]);
  if (cardsResult.error) throw new Error(`Loading the deck's cards failed: ${cardsResult.error.message}`);
  if (combosResult.error) throw new Error(`Loading the deck's combos failed: ${combosResult.error.message}`);
  if (affinityResult?.error) throw new Error(`Loading card pairs failed: ${affinityResult.error.message}`);
  return {
    corpus,
    combos: combosOf(combosResult.data ?? [], input.commanderIds).combos,
    affinity: affinityResult ? affinityOf(affinityResult.data).affinity : null,
    ...servedCards(asCards(cardsResult.data), corpus, identityMonths, checkedAt),
  };
}

/**
 * Replacement candidates for a card, read in one round: the stored substitutes under the deck's filters, each with its
 * tag matches (names included), card row and play rates, then the looser rungs when those are too few (T088), plus the
 * target's row. Null when the target isn't in the catalog.
 */
export async function loadServedSwapPool(db: PublicClient, input: ServedSwapInput & { targetCardId: number }): Promise<SwapPool | null> {
  const pools = await loadServedSwapPools(db, { ...input, targetCardIds: [input.targetCardId] });
  return pools.get(input.targetCardId) ?? null;
}

/** What a swap pool is read under, whatever the card it replaces. */
export interface ServedSwapInput {
  commanderIds: readonly number[];
  includeGameChangers: boolean;
  excludeIds: readonly number[];
  ownedIds: readonly number[] | null;
  poolSize: number;
  identityMask?: number | undefined;
}

/** A card's candidates as either read gives them, best first within each rung. */
interface SwapRow {
  cardId: number | null;
  tagSimilarity: number;
  stapleScore: number;
  functionalTwin: boolean;
  matches: readonly RawMatch[];
  rung: number;
}

/** What the reads behind several cards' pools come to: each target's rows, and the cards and tags they name. */
interface SwapRows {
  rows: Map<number, SwapRow[]>;
  cards: ServingCard[];
  tags: Map<string, TagRef>;
}

interface RawTag {
  id: string;
  slug: string;
  label: string;
}

const tagsById = (tags: readonly RawTag[]) =>
  new Map(tags.map((t) => [t.id, { id: t.id as TagId, slug: t.slug, label: t.label } satisfies TagRef]));

/** A tag match in a jsonb answer: [target tag, candidate tag, the tag they meet at (null: the same tag), distance]. */
type MatchTuple = [string, string, string | null, number];

const rawMatchOf = ([targetTagId, candidateTagId, viaTagId, distance]: MatchTuple): RawMatch => ({
  targetTagId,
  candidateTagId,
  viaTagId,
  distance,
});

/** Tag matches with their tags' names; one whose tag is gone is left out. */
const tagMatchesOf = (matches: readonly RawMatch[], tags: ReadonlyMap<string, TagRef>): TagMatch[] =>
  matches.flatMap((m) => {
    const targetTag = tags.get(m.targetTagId);
    const candidateTag = tags.get(m.candidateTagId);
    if (!targetTag || !candidateTag) return [];
    return [{ targetTag, candidateTag, via: m.viaTagId ? (tags.get(m.viaTagId) ?? null) : null, distance: m.distance }];
  });

/** serving_swap_pools' answer: rows as [card, tag similarity, staple score, twin, matches, rung]. */
interface SwapPoolsValue {
  pools: Record<string, [number, number, number, boolean, MatchTuple[], number][]>;
  cards: ServingCard[];
  tags: RawTag[];
}

/** Several cards' candidates in one read; null on a database without the function yet (the app can deploy first). */
async function swapRowsTogether(db: PublicClient, input: ServedSwapInput, targetCardIds: readonly number[]): Promise<SwapRows | null> {
  const { data, error } = await db.rpc("serving_swap_pools", {
    p_targets: [...targetCardIds],
    p_commander_ids: [...input.commanderIds],
    p_exclude: [...input.excludeIds],
    p_allow_game_changers: input.includeGameChangers,
    p_limit: input.poolSize,
    ...(input.ownedIds ? { p_owned: [...input.ownedIds] } : {}),
  });
  if (error?.code === NO_SUCH_FUNCTION) return null;
  if (error) throw new Error(`Swap candidates failed: ${error.message}`);
  const value = data as unknown as SwapPoolsValue;
  const rowsOf = ([
    cardId,
    tagSimilarity,
    stapleScore,
    functionalTwin,
    matches,
    rung,
  ]: SwapPoolsValue["pools"][string][number]): SwapRow => ({
    cardId,
    tagSimilarity,
    stapleScore,
    functionalTwin,
    matches: matches.map(rawMatchOf),
    rung,
  });
  return {
    rows: new Map(Object.entries(value.pools).map(([target, rows]) => [Number(target), rows.map(rowsOf)])),
    cards: value.cards,
    tags: tagsById(value.tags),
  };
}

/**
 * How many cards' candidates are read at once, each a query of its own. More only wait for the database's two cores, and
 * past the 3 s a visitor's query may take they fail there, Build's beside them.
 */
const SWAP_READS_AT_ONCE = 3;

/** Several cards' candidates, one read a card. */
async function swapRowsApart(db: PublicClient, input: ServedSwapInput, targetCardIds: readonly number[]): Promise<SwapRows> {
  const commanderIds = [...input.commanderIds];
  const [results, targets] = await Promise.all([
    inBatches(targetCardIds, SWAP_READS_AT_ONCE, async (target) => {
      const { data, error } = await db.rpc("serving_swap_candidates", {
        p_target: target,
        p_commander_ids: commanderIds,
        p_exclude: [...input.excludeIds],
        p_allow_game_changers: input.includeGameChangers,
        p_limit: input.poolSize,
        ...(input.ownedIds ? { p_owned: [...input.ownedIds] } : {}),
        ...(input.identityMask !== undefined ? { p_identity_mask: input.identityMask } : {}),
      });
      // Thrown here, so a read that failed stops the ones still waiting.
      if (error) throw new Error(`Swap candidates failed: ${error.message}`);
      return data ?? [];
    }),
    db.rpc("serving_cards", { p_commander_ids: commanderIds, p_card_ids: [...targetCardIds] }),
  ]);
  if (targets.error) throw new Error(`Loading the card failed: ${targets.error.message}`);
  const found = results.flat();
  return {
    rows: new Map(
      targetCardIds.map((target, at) => [
        target,
        results[at]!.map((r) => ({
          cardId: r.card.card_id,
          tagSimilarity: r.tag_similarity,
          stapleScore: r.staple_score,
          functionalTwin: r.is_functional_twin,
          matches: (r.matches ?? []) as unknown as RawMatch[],
          rung: r.rung,
        })),
      ]),
    ),
    cards: [...asCards(targets.data), ...found.map((r) => r.card)],
    tags: tagsById(found.flatMap((r) => (r.match_tags ?? []) as unknown as RawTag[])),
  };
}

/**
 * The pools for several cards of one deck, in one round: the commanders' decks and the price date are read once, and the
 * candidates of every card in one query (`serving_swap_pools`). A card that isn't in the catalog has none.
 */
export async function loadServedSwapPools(
  db: PublicClient,
  input: ServedSwapInput & { targetCardIds: readonly number[] },
): Promise<Map<number, SwapPool>> {
  const targetCardIds = [...new Set(input.targetCardIds)];
  const pools = new Map<number, SwapPool>();
  if (targetCardIds.length === 0) return pools;
  // One card has nothing to share, and only its own read takes a card page's colours.
  const together = targetCardIds.length > 1 && input.identityMask === undefined;
  const [found, corpus, identityMonths, checkedAt] = await Promise.all([
    (async () => (together ? await swapRowsTogether(db, input, targetCardIds) : null) ?? swapRowsApart(db, input, targetCardIds))(),
    loadCommanderCorpus(db, [...input.commanderIds]),
    loadIdentityMonths(db),
    pricesCheckedAt(db),
  ]);
  const cards = servedCards(found.cards, corpus, identityMonths, checkedAt);

  for (const targetCardId of targetCardIds) {
    const targetRow = cards.rows.get(targetCardId);
    if (!targetRow) continue;
    pools.set(targetCardId, {
      target: rankCardOf(targetRow),
      corpus,
      candidates: (found.rows.get(targetCardId) ?? []).flatMap((r): SwapPoolCandidate[] => {
        const row = r.cardId === null ? undefined : cards.rows.get(r.cardId);
        if (r.cardId === null || !row) return [];
        return [
          {
            cardId: r.cardId,
            card: rankCardOf(row),
            tagSimilarity: r.tagSimilarity,
            stapleScore: r.stapleScore,
            functionalTwin: r.functionalTwin,
            match: SWAP_MATCH_BY_RUNG[r.rung] ?? "tags",
            matchedTags: tagMatchesOf(r.matches, found.tags),
            rates: cards.rates.get(r.cardId) ?? null,
            roles: cards.roles.get(r.cardId) ?? [],
          },
        ];
      }),
    });
  }
  return pools;
}

/** A card as serving_swap_ranks gives it: what ranking reads of it, and its counts. */
type SwapRankRow = CardCounts &
  Pick<CardRow, "name" | "mana_value" | "mana_cost" | "type_line" | "color_identity" | "game_changer" | "keywords" | "is_basic_land"> &
  Pick<CardRow, "reference_price_usd" | "reference_price_finish" | "prices_as_of"> & { card_id: number };

/** serving_swap_ranks' answer: rows as [card, tag similarity, staple score, twin, rung], each card's values in `columns`' order. */
interface SwapRanksValue {
  pools: Record<string, [number, number, number, boolean, number][]>;
  columns: string[];
  cards: unknown[][];
}

const swapRankCardOf = (row: SwapRankRow): SwapRankCard => ({
  summary: {
    id: row.card_id as CardId,
    name: row.name,
    typeLine: row.type_line,
    manaValue: row.mana_value,
    manaCost: row.mana_cost ?? "",
    keywords: row.keywords ?? [],
    gameChanger: row.game_changer,
    price: priceOf(row),
  },
  colorIdentity: row.color_identity,
  isBasicLand: row.is_basic_land,
});

/**
 * Several cards' pools as ranking reads them, in one query (`serving_swap_ranks`): what the winners show comes from
 * `loadSwapShown` once they are known. On a database without the function yet (the app can deploy first) the candidates
 * come with all of it, from `loadServedSwapPools`. A card that isn't in the catalog has no pool.
 */
export async function loadServedSwapRanks(
  db: PublicClient,
  input: Omit<ServedSwapInput, "identityMask"> & { targetCardIds: readonly number[] },
): Promise<Map<number, SwapRankPool>> {
  const targetCardIds = [...new Set(input.targetCardIds)];
  if (targetCardIds.length === 0) return new Map();
  const [{ data, error }, corpus, identityMonths, checkedAt] = await Promise.all([
    db.rpc("serving_swap_ranks", {
      p_targets: targetCardIds,
      p_commander_ids: [...input.commanderIds],
      p_exclude: [...input.excludeIds],
      p_allow_game_changers: input.includeGameChangers,
      p_limit: input.poolSize,
      ...(input.ownedIds ? { p_owned: [...input.ownedIds] } : {}),
    }),
    loadCommanderCorpus(db, [...input.commanderIds]),
    loadIdentityMonths(db),
    pricesCheckedAt(db),
  ]);
  if (error?.code === NO_SUCH_FUNCTION) return loadServedSwapPools(db, input);
  if (error) throw new Error(`Swap candidates failed: ${error.message}`);
  const value = data as unknown as SwapRanksValue;
  const cards = new Map(
    value.cards.map((values) => {
      const row = Object.fromEntries(value.columns.map((column, at) => [column, values[at]])) as unknown as SwapRankRow;
      const card = swapRankCardOf(withPriceCheck(row, checkedAt));
      return [row.card_id, { card, rates: corpus.available ? cardCorpusOf(row, corpus, identityMonths) : null }] as const;
    }),
  );

  const pools = new Map<number, SwapRankPool>();
  for (const targetCardId of targetCardIds) {
    const target = cards.get(targetCardId);
    if (!target) continue;
    const candidates = (value.pools[targetCardId] ?? []).flatMap(
      ([cardId, tagSimilarity, stapleScore, functionalTwin, rung]): SwapRankCandidate[] => {
        const found = cards.get(cardId);
        return found ? [{ cardId, ...found, tagSimilarity, stapleScore, functionalTwin, match: SWAP_MATCH_BY_RUNG[rung] ?? "tags" }] : [];
      },
    );
    pools.set(targetCardId, { target: target.card, corpus, candidates });
  }
  return pools;
}

/** A replacement that will be shown: the card it replaces, and the rung that found it. */
export interface SwapPairAsked {
  targetId: number;
  cardId: number;
  match: SwapMatch;
}

/** What suggestions show beyond their ranking: whole cards with their tracked roles, and each pair's tag matches. */
export interface SwapShown {
  cards: ReadonlyMap<number, { summary: CardSummary; roles: string[] }>;
  matchesOf: (pair: SwapPairAsked) => TagMatch[];
}

const pairKey = (targetId: number, cardId: number, rung: number) => `${targetId}:${cardId}:${rung}`;

/** The cards and tag matches of the replacements that won, in one round. A request shows at most 20 for each of 20 cards. */
export async function loadSwapShown(db: PublicClient, cardIds: readonly number[], pairs: readonly SwapPairAsked[]): Promise<SwapShown> {
  // Nothing in common to read for a card that only fills the same slot.
  const matched = pairs.filter((p) => p.match !== "slot");
  const [cards, matches, checkedAt] = await Promise.all([
    // No commanders: the play rates are the ranking's, read already.
    cardIds.length > 0 ? db.rpc("serving_cards", { p_commander_ids: [], p_card_ids: [...new Set(cardIds)] }) : null,
    matched.length > 0
      ? db.rpc("serving_swap_matches", {
          p_targets: matched.map((p) => p.targetId),
          p_cards: matched.map((p) => p.cardId),
          p_rungs: matched.map((p) => RUNG_BY_SWAP_MATCH[p.match]),
        })
      : null,
    pricesCheckedAt(db),
  ]);
  if (cards?.error) throw new Error(`Loading the replacements failed: ${cards.error.message}`);
  if (matches?.error) throw new Error(`Loading what the replacements share failed: ${matches.error.message}`);
  const value = (matches?.data ?? { matches: [], tags: [] }) as unknown as {
    matches: [number, number, number, MatchTuple[]][];
    tags: RawTag[];
  };
  const tags = tagsById(value.tags);
  const byPair = new Map(
    value.matches.map(([targetId, cardId, rung, rows]) => [pairKey(targetId, cardId, rung), tagMatchesOf(rows.map(rawMatchOf), tags)]),
  );
  return {
    cards: new Map(
      asCards(cards?.data).flatMap((card) =>
        card.card_id === null
          ? []
          : [[card.card_id, { summary: toCardSummary(cardRowOf(card, checkedAt)), roles: (card.role_ids ?? []) as string[] }] as const],
      ),
    ),
    matchesOf: (pair) => byPair.get(pairKey(pair.targetId, pair.cardId, RUNG_BY_SWAP_MATCH[pair.match])) ?? [],
  };
}

/**
 * A pool for the rater or a commander page, read in one round with its cards: the commander's own decks whenever any
 * count (the colours' most played cards otherwise), over every source key.
 */
export async function loadServedDeckPool(
  db: PublicClient,
  input: { commanderIds: readonly number[]; exclude: readonly number[]; limit: number },
): Promise<{ corpus: CommanderCorpus; poolIds: number[]; pool: ServedCards; commanderRows: Map<number, CardRow> }> {
  const commanderIds = [...input.commanderIds];
  const [poolResult, corpus, commandersResult, identityMonths, checkedAt] = await Promise.all([
    db.rpc("serving_add_pool", {
      p_commander_ids: commanderIds,
      p_exclude: [...input.exclude],
      p_allow_game_changers: true,
      p_limit: input.limit,
      p_mode: "decks",
    }),
    loadCommanderCorpus(db, commanderIds),
    db.rpc("serving_cards", { p_commander_ids: commanderIds, p_card_ids: commanderIds }),
    loadIdentityMonths(db),
    pricesCheckedAt(db),
  ]);
  if (poolResult.error) throw new Error(`Loading the pool failed: ${poolResult.error.message}`);
  if (commandersResult.error) throw new Error(`Loading commanders failed: ${commandersResult.error.message}`);
  const rows = poolResult.data ?? [];
  const kinds = new Set(rows.map((r) => r.pool as PoolKind));
  // A pair no key knows draws on its partners' decks whenever there are any.
  const chosen: PoolKind = kinds.has("commander")
    ? "commander"
    : kinds.has("partners") && corpus.sources.length > 0
      ? "partners"
      : "baseline";
  const poolCards = rows
    .filter((r) => r.pool === chosen)
    .sort((a, b) => a.position - b.position)
    .map((r) => r.card);
  return {
    corpus,
    poolIds: poolCards.flatMap((c) => (c.card_id === null ? [] : [c.card_id])),
    pool: servedCards(poolCards, corpus, identityMonths, checkedAt),
    commanderRows: servedCards(asCards(commandersResult.data), corpus, identityMonths, checkedAt).rows,
  };
}

/** Rows, play rates and roles for cards the request already knows (a commander page's own top list). */
export async function loadServedCards(
  db: PublicClient,
  corpus: CommanderCorpus,
  commanderIds: readonly number[],
  cardIds: readonly number[],
): Promise<ServedCards> {
  const [cardsResult, identityMonths, checkedAt] = await Promise.all([
    db.rpc("serving_cards", { p_commander_ids: [...commanderIds], p_card_ids: [...cardIds] }),
    loadIdentityMonths(db),
    pricesCheckedAt(db),
  ]);
  if (cardsResult.error) throw new Error(`Loading cards failed: ${cardsResult.error.message}`);
  return servedCards(asCards(cardsResult.data), corpus, identityMonths, checkedAt);
}

/** The tracked role ids of some cards, for Deck stats and the roles a suggestion carries (T045). */
export async function loadCardRoles(db: PublicClient, cardIds: readonly number[]): Promise<Map<number, string[]>> {
  const roles = new Map<number, string[]>();
  if (cardIds.length === 0) return roles;
  const ids = [...new Set(cardIds)];
  // Nearly always one page: a 100-card deck holds about a hundred rows.
  for (let from = 0; ; from += CARD_ROLE_PAGE_ROWS) {
    const { data, error } = await db
      .from("card_roles")
      .select("card_id, role_id")
      .in("card_id", ids)
      .order("card_id")
      .order("role_id")
      .range(from, from + CARD_ROLE_PAGE_ROWS - 1);
    if (error) throw new Error(`Loading card roles failed: ${error.message}`);
    for (const row of data) roles.set(row.card_id, [...(roles.get(row.card_id) ?? []), row.role_id]);
    if (data.length < CARD_ROLE_PAGE_ROWS) return roles;
  }
}
