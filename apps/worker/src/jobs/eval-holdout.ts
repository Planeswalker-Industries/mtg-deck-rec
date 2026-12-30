import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { availability } from '@mtg/core/collection';
import {
  bandOf,
  bracketLimitsOf,
  COUNTED_BANDS,
  defaultIncludeGameChangers,
  forCommanders,
  COMMANDER_DECK_SIZE,
  isTournament,
  maskToIdentity,
  type BracketBand,
  type ComboFacts,
  type CountedBand,
} from '@mtg/core/commander';
import type { AddSuggestion, Bracket, CardId, CardSummary, OracleId, RecContext, ScoreBreakdown, StatTargets } from '@mtg/core/contract';
import {
  applyCard,
  buildTally,
  CURVE_TOP_MANA_VALUE,
  gradeDeck as gradeStats,
  manaLetters,
  planFixes,
  toTallyCard,
  type BracketInput,
  type DeckTally,
  type FixCard,
  type TallyEntry,
} from '@mtg/core/journey';
import {
  ADD_POOL_SIZE,
  addPoolScore,
  BASIC_LAND_NAMES,
  buildDeck,
  bootstrapMean,
  cardPrior,
  commanderShare,
  countsFromTotals,
  curveTargetsFor,
  decksSinceRelease,
  evaluateGate,
  fuseRanks,
  RRF_K,
  globalPairs,
  identityBaselineDecks,
  isDerivedPair,
  isFrontLand,
  isHeldOut,
  keyPairs,
  landTargets,
  manaSymbols,
  nearestDecks,
  pairedSliceLift,
  neighbourIndex,
  neighbourVotes,
  pageEvidence,
  pairNeighbours,
  parseCorpusSettings,
  parseEvalConfig,
  parsePairSettings,
  parseScoringConfig,
  pickCorpusSources,
  pmiIndex,
  scaledPrior,
  precisionAt,
  byStaple,
  rankAdds,
  rankCuts,
  recallAt,
  roleTargetsFor,
  sample,
  seededRandom,
  servedCardRates,
  sizeBucket,
  sliceMean,
  splitBasics,
  sourceDeckTotals,
  sourcesBandCounts,
  sourcesGroups,
  sumBracketBands,
  sourcesConfidence,
  stableUnit,
  weightedSampler,
  type AffinityInput,
  couldHaveRun,
  type EaseContext,
  type BaselineCounts,
  type BasicColour,
  type BracketBandCounts,
  type CardFacts,
  type CardPlayRates,
  type CorpusKey,
  type CorpusSettings,
  type DeckScores,
  type SliceLift,
  type SliceMean,
  type EvalConfig,
  type Interval,
  type NeighbourIndex,
  type PairRow,
  type PairSettings,
  type PmiIndex,
  type RankCard,
  type RankCorpus,
  type RoleTarget,
  type RowSums,
  type ScoringConfig,
  type SourceDeckTotals,
  type WeightedSampler,
  type GradeInputsOf,
  type LandEntry,
  type GroupProfile,
} from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { EasePool } from '../lib/ease-pool';
import {
  newEaseCoverage,
  type EaseCoverage,
  easeCoverageCheck,
  withEaseCoverage,
  evalEaseContext,
  evalEaseModels,
  thinnedEaseModels,
  type EvalEaseModel,
  nearCopies,
  NO_EVAL_EASE,
} from './eval-ease';
import {
  countedCardIds,
  hasAppPlaced,
  loadCatalog,
  loadCorpusConfig,
  loadCorpusDecks,
  resolveDeck,
  TOPDECK_SOURCE,
  uncountedSources,
  type CatalogCard,
  type CorpusConfig,
} from '../lib/corpus';
import { loadBracketData, type BracketData } from '../lib/bracket-data';
import { connect, fromOneMoment, type Sql } from '../lib/db';
import { codeHash, inputHashes, NO_PROGRESS, openProgress, resumedNote, type Progress } from '../lib/eval-progress';
import { loadScoringRows, readSnapshot, withLearned } from '../lib/eval-snapshot';
import {
  cardBands,
  CEDH_INDEX,
  countCedhDeck,
  countDeck,
  decksWithOf,
  deckBracketOf,
  emptyAggregate,
  globalCardCounts,
  globalStatRows,
  identityBands,
  identityMonths,
  keyGroupStats,
  noBands,
  type KeyAggregate,
} from '../lib/key-stats';
import { edhrecProfiles, loadEdhrecHeaders, loadEdhrecPages, loadPairPoolDepth, type PageRows } from '../lib/serving';

/**
 * `cli eval:holdout` (T058). Holds out a seeded share of the collated
 * decks, rebuilds every play rate from the rest in memory, and grades the app's own ranking (`@mtg/core/scoring`
 * `rankAdds`, `rankCuts`) on the held-out decks:
 *
 * - adds: hide some nonland cards, ask for adds, count how many hidden cards come back in the top k (recall@k), and how
 *   many of those hits are generic staples (the "Sol Ring rate");
 * - cuts: plant cards from other commanders' decks, ask for cuts, count how many planted cards are in the top k;
 * - collection mode: the player owns the hidden cards and a popular sample of others, adds limited to owned cards;
 * - small commanders, simulated: commanders with plenty of decks keep only a few of their training decks;
 * - builds (T063): a deck built for each held-out deck's commander and estimated bracket, every card available,
 *   against the held-out decks: the share of their cards it holds, and how far its lands, basics and roles are off;
 * - repair (T085): a held-out deck per commander loses some role cards for basic lands, and Fix's plan (`planFixes`)
 *   is graded on the Deck stats lines it brings back in line, reported only;
 * - neighbours: deck-neighbour voting (`@mtg/core/scoring` `neighbours.ts`) on the same hidden cards, alone and fused
 *   with today's list, against today's ranking, reported only;
 * - agreement with EDHREC's lists and with authors' declared brackets, reported only.
 *
 * A plain run grades adds (all the gate reads), cuts and collection mode. The simulation, builds and repair are most of
 * a full run's time and are reported only: `--full` runs them too, `--only builds,repair` picks sections (adds always
 * run). The report says how long each part took.
 *
 * With `--candidate <file.json>` (`{ "scoring": {...}, "corpus": {...} }`, merged over today's settings) it runs both
 * on the same split and applies the gate. `--time-split` holds out every deck updated after the EDHREC snapshot instead
 * of a random share, which is how anything EDHREC touches must be tested (its numbers already include many of our
 * older decks). Writes a report to `$MTG_DATA_DIR/reports`; reads only.
 *
 * A run on a snapshot (`--from`) saves each graded commander of each arm, and the same command continues a stopped one
 * (`lib/eval-progress.ts`). A run on the database saves nothing: other jobs write to it, and a continued run would grade
 * some commanders on one state of it and the rest on another.
 */

/** Exit code of a run with nothing to grade: neither a pass (0) nor a failed gate (1), so no script reads it as cleared. */
const EXIT_NOT_GRADED = 2;

/** Hidden and planted cards are drawn per deck from the seed and the deck's id, so both runs see the same ones. */
export const HIDE_SALT = 'hide';
const PLANT_SALT = 'plant';
const OWN_SALT = 'own';
const SIMULATE_SALT = 'simulate';
const REPAIR_SALT = 'repair';
/**
 * Role cards a repaired deck loses, each for a basic land: about the hole the owner's walkthrough of 2026-11-11 left
 * (Ramp 4 under its target, Card advantage 7).
 */
const REPAIR_REMOVED_CARDS = 5;
/** Decks repaired per commander: one keeps the check to a small share of the run's time. */
const REPAIR_DECKS_PER_COMMANDER = 1;
/**
 * Held-out decks graded per simulated commander at each deck count. The table is a mean over commanders, so a few
 * decks each place it; grading all of them was most of the run's add rankings.
 */
const SIMULATED_DECKS_PER_COMMANDER = 5;
/** The sections a run may leave out. Adds are not one: the gate reads them, so every run grades them. */
const OPTIONAL_SECTIONS = ['cuts', 'collection', 'simulate', 'builds', 'repair', 'neighbours'] as const;
export type EvalSection = (typeof OPTIONAL_SECTIONS)[number];
/** A plain run's sections: the ones a ranking change moves, at a fraction of a full run's time. */
const QUICK_SECTIONS: readonly EvalSection[] = ['cuts', 'collection'];
/** `--only` may name adds too, which always run. */
const ALWAYS_SECTION = 'adds';
/**
 * `scoring.build` keys only Build reads (`buildDeck`). Its land counts and colour caps aren't among them: Add's mana fix,
 * the repair check and Deck stats read those too.
 */
export const BUILD_ONLY_KEYS = ['scorer', 'qualityFloor', 'pairGatePlayedMin', 'pairGateBands', 'pairGateOwnPairs'] as const;
/** The one section that builds decks. */
const BUILD_SECTION: EvalSection = 'builds';

/**
 * The keys a candidate file sets, when they are all Build-only keys and the run doesn't build: nothing the run grades reads
 * them, so the candidate ranks every graded deck as today's settings do and its pass would repeat the baseline's. Null
 * when the candidate pass has something to grade.
 */
export function unreadCandidateKeys(overrides: unknown, sections: ReadonlySet<EvalSection>): string[] | null {
  if (sections.has(BUILD_SECTION) || overrides === null || typeof overrides !== 'object') return null;
  const { scoring, ...rest } = overrides as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || scoring === null || typeof scoring !== 'object') return null;
  const { build, ...otherScoring } = scoring as Record<string, unknown>;
  if (Object.keys(otherScoring).length > 0 || build === null || typeof build !== 'object') return null;
  const keys = Object.keys(build);
  const buildOnly = (key: string) => (BUILD_ONLY_KEYS as readonly string[]).includes(key);
  return keys.length > 0 && keys.every(buildOnly) ? keys : null;
}
/** The repair check asks for the top bracket, so no bracket rule is in play: the damage doesn't touch one. */
const REPAIR_BRACKET: Bracket = 5;
/** Every candidate is ranked when grading, not a display-sized slice. */
const ALL_CATEGORIES = ADD_POOL_SIZE;
const UINT32_RANGE = 2 ** 32;
const MS_PER_SECOND = 1000;
/** Neighbour counts the neighbours section tries: from a tight vote to a broad one (session kNN's usual range). */
const NEIGHBOUR_COUNTS = [25, 50, 100, 200] as const;
/**
 * A training deck this close to a held-out deck (Jaccard over their full card sets) is a copy of it, at most a few cards
 * changed: its vote would hand back the hidden cards. The guarded arms skip such decks; the raw arm keeps them, to show
 * how much copies would flatter the vote.
 */
const NEAR_DUPLICATE_JACCARD = 0.9;
/** The neighbours section's row for today's ranking, graded on the same decks. */
const TODAY_ARM = 'today';

export interface EvalDeck {
  id: string;
  source: string;
  sourceDeckId: string;
  key: string;
  commanderIds: number[];
  identity: number;
  month: string;
  /** Non-basic cards in the 99. */
  cardIds: number[];
  /**
   * A player's saved deck: the cards of `cardIds` the app placed, which training counts leave out as the tally does
   * (`countDeck`). Absent from a snapshot taken before T135, and when none.
   */
  appPlacedIds?: number[];
  basicLands: number;
  /** Over commanders and cards (hex): the same deck posted on two sites has the same hash. */
  contentHash: string;
}

export interface Data {
  catalog: Map<number, CatalogCard>;
  cards: Map<number, RankCard>;
  nonland: Set<number>;
  gameChangers: Set<number>;
  facts: Map<number, CardFacts>;
  roles: Map<number, string[]>;
  roleTargets: RoleTarget[];
  /**
   * Every source's resolved decks, in corpus.decks id order, cross-posted copies included: an arm picks the ones it
   * trains on (`countedDecks`), and a split keeps a deck's copies on one side (`splitDeckOf`).
   */
  decks: EvalDeck[];
  /** EDHREC pages by commander set ('c1:c2', c2 0 for one). */
  pages: Map<string, PageRows>;
  /** 'YYYY-MM' of the EDHREC snapshot: decks updated after it can't be in EDHREC's numbers. */
  edhrecMonth: string | null;
  /**
   * The brackets authors and players declared (corpus.decks.declared_bracket), by deck id (`source:sourceDeckId`): a
   * yardstick for our estimate only, never a score or a feature.
   */
  declaredBrackets: Map<string, number>;
  /** Each basic land's row by colour, for builds. */
  basics: Map<BasicColour, RankCard>;
  /** Each card's global staple score (card_stats, from printings, not the corpus), as the app serves it (T083). */
  staples: Map<number, number>;
  /**
   * The mana each card makes or finds, as the app's card summaries carry it. Builds (`buildCards`), the repair check
   * and the Build checklist read it; the add lists leave it, since their mana weight is 0.
   */
  mana: Map<number, ManaFields>;
  /**
   * Which lands enter tapped, always or maybe (T144), as `serving_build_part` serves them to Build. Absent from a
   * snapshot: `eval:ranker` fills it from the snapshot's Tagger tags.
   */
  landEntry?: LandEntry;
}

type ManaFields = Pick<CardSummary, 'producedMana' | 'findsMana' | 'findsBasicOnly' | 'layout'>;

interface ManaRow {
  produced_mana: string[] | null;
  fetchable_mana: string[] | null;
  fetchable_basic_only: boolean | null;
  layout: string | null;
}

/** A card's mana fields as the app's summaries carry them. */
function manaFieldsOf(d: ManaRow): ManaFields {
  const producedMana = manaLetters(d.produced_mana ?? []);
  const findsMana = manaLetters(d.fetchable_mana ?? []);
  return {
    ...(producedMana ? { producedMana } : {}),
    ...(findsMana ? { findsMana } : {}),
    ...(findsMana && d.fetchable_basic_only ? { findsBasicOnly: true } : {}),
    ...(d.layout ? { layout: d.layout } : {}),
  };
}

/*
 * The site reads these two from app_config.land_entry; a snapshot holds no such row, so they are copies of its seed
 * (`20261215000100_land_entry.sql`), held to it by the `land-entry-*` mirror rows in scripts/check-rules.mjs.
 */
/** Tagger "tapland": non-basic lands that come into play tapped (app_config.land_entry.tappedTagId). */
export const TAPLAND_TAG_ID = '66cf0e37-bf81-4ef6-9b07-f319f44efe7c';
/** Tagger "conditional-tapland": lands that enter tapped or untapped by a condition (app_config.land_entry.conditionalTagId). */
export const CONDITIONAL_TAPLAND_TAG_ID = 'f45f1a50-c48d-4312-87b0-ef7fd4b43852';

/**
 * Which lands enter tapped, as `serving_build_part` serves them to Build (T144): always (Tagger `tapland`, not
 * `conditional-tapland`) or maybe (`conditional-tapland`). Nonland cards (a spell with a land back face) are left out.
 */
export function landEntryOf(
  data: Pick<Data, 'nonland'>,
  cardTags: ReadonlyMap<number, readonly number[]>,
  tagIds: readonly string[],
): LandEntry {
  const tapped = tagIds.indexOf(TAPLAND_TAG_ID);
  const conditional = tagIds.indexOf(CONDITIONAL_TAPLAND_TAG_ID);
  if (tapped < 0 || conditional < 0) throw new Error('The snapshot lacks the tapland tags.');
  const entry = { tapped: new Set<number>(), mayTap: new Set<number>() };
  for (const [id, tags] of cardTags) {
    if (data.nonland.has(id)) continue;
    if (tags.includes(conditional)) entry.mayTap.add(id);
    else if (tags.includes(tapped)) entry.tapped.add(id);
  }
  return entry;
}

/** Which lands enter tapped (`Data.landEntry`), read as `serving_build_part` reads it: the tag ids in `land_entry`. */
export async function loadLandEntry(sql: Sql): Promise<LandEntry> {
  const rows = await sql<{ card_id: number; conditional: boolean }[]>`
    with g as (
      select (value ->> 'tappedTagId')::uuid as tapped, (value ->> 'conditionalTagId')::uuid as conditional
      from public.app_config where key = 'land_entry'
    )
    select t.card_id, bool_or(k.ancestor_id = g.conditional) as conditional
    from g
    join public.tag_closure k on k.ancestor_id in (g.tapped, g.conditional)
    join public.card_tags t on t.tag_id = k.descendant_id
    group by t.card_id
  `;
  return {
    tapped: new Set(rows.filter((r) => !r.conditional).map((r) => r.card_id)),
    mayTap: new Set(rows.filter((r) => r.conditional).map((r) => r.card_id)),
  };
}

/**
 * Every live card's mana fields (`Data.mana`), for a snapshot taken without them: the Build checklist's colour rows
 * read them (T142). Card ids are the database's own, which a local snapshot shares.
 */
export async function loadManaFields(sql: Sql): Promise<Map<number, ManaFields>> {
  const rows = await sql<(ManaRow & { id: number })[]>`
    select id, produced_mana, fetchable_mana, fetchable_basic_only, layout from public.cards where deleted_at is null
  `;
  return new Map(rows.map((d) => [d.id, manaFieldsOf(d)]));
}

/**
 * Our bracket for a deck, as the precompute's tally rules it (`deckBracketOf`): from every signal (Game Changers, mass
 * land denial, extra turns and its complete combos), or 5 for a TopDeck deck. Never an author's declared bracket.
 */
export function estimateDeck(deck: EvalDeck, data: Data, brackets: BracketData): Bracket {
  return deckBracketOf(deck.source, deck.cardIds, deck.commanderIds, brackets, (id) => data.gameChangers.has(id));
}

export interface Settings {
  /** How pairs are counted (`app_config.pairs`, T064). */
  pairs: PairSettings;
  corpus: CorpusSettings;
  config: CorpusConfig;
  scoring: ScoringConfig;
  /** A deck-only ranker for Add and Fix. Build reads scoring. */
  deckScoring?: ScoringConfig;
  eval: EvalConfig;
  /** app_config.precompute.pairPoolDepth: a derived pair's pool stops there, as the stored one does (T070). */
  pairPoolDepth: number;
  /** The sections this run grades besides adds. */
  sections: ReadonlySet<EvalSection>;
}

/** Time spent per part of a run, so a slow run shows where it went. */
export interface Clock {
  ms: Record<string, number>;
  time<T>(part: string, work: () => T): T;
}

export function startClock(): Clock {
  const ms: Record<string, number> = {};
  return {
    ms,
    time(part, work) {
      const from = performance.now();
      try {
        return work();
      } finally {
        ms[part] = (ms[part] ?? 0) + performance.now() - from;
      }
    },
  };
}

/** For a caller whose time is counted as a whole (the simulation). */
const NO_CLOCK: Clock = { ms: {}, time: (_part, work) => work() };

export const timings = (ms: Record<string, number>) =>
  Object.entries(ms)
    .map(([part, t]) => `${part} ${Math.round(t / MS_PER_SECOND)} s`)
    .join(', ');

/** Play rates rebuilt from a set of training decks: per key, and the baseline over all of them. */
export interface Training {
  aggregates: Map<string, EvalAggregate>;
  keys: CorpusKey[];
  keyByIndex: Map<number, string>;
  keysByCommander: Map<number, CorpusKey[]>;
  baseline: Map<number, BaselineCounts>;
  identityMonths: Map<number, Record<string, number>>;
  /** Each card's decks per bracket band over every key, as card_global_stats.band_decks_with holds them. */
  bandsWith: Map<number, BracketBandCounts>;
  /** Decks per bracket band of each colour identity, indexed by identity bitmask, as corpus_identity_stats holds them. */
  identityBands: (BracketBandCounts | null)[];
  /** Decks per bracket band over every colour identity, as summed from corpus_identity_stats. */
  globalBandDecks: BracketBandCounts | null;
  /** Baseline candidates per colour identity, best first, built on first use. */
  baselineOrder: Map<number, number[]>;
  /** The cards the cut and collection tests draw from per colour identity, by popularity, built on first use. */
  plantable: Map<number, WeightedSampler<number>>;
  /** Card pairs from the training decks (T064): the corpus's, and each key's on first use. */
  pairs?: { global: PmiIndex; ownFor: (key: string) => PmiIndex };
}

/** One commander set under one training: its corpus, its candidates in pool order, and play rates on demand. */
export interface SetModel {
  /** Carries `groups` only with `scoring.corpus.bandTargets` on, as the app's corpus does (T143). */
  corpus: RankCorpus;
  /**
   * Each bracket group's profile from the training decks, over the sources as the app weighs them (`sourcesGroups`),
   * whatever the switch: the Build checklist grades every run against the group targets these make.
   */
  groups: Partial<Record<BracketBand, GroupProfile>>;
  /** The set's own decks and the partner decks it borrowed, as Deck stats' label names them. */
  ownDeckCount: number;
  borrowedDeckCount: number;
  mask: number;
  ordered: number[];
  /** The colours' most played cards, which a collection's pool draws on beside the commander's (T059). */
  colours: number[];
  /** Card pairs for a deck under these commanders (T064), with up to `neighbours` cards its pairs point to. */
  affinityFor: (deckIds: readonly number[], neighbours: number, eligible: (cardId: number) => boolean) => AffinityInput | null;
  rates: (cardId: number) => CardPlayRates;
}

/** The serving tables' key for a commander set: 'c1:c2', with c2 0 for a single commander. */
const setKeyOf = (commanderIds: readonly number[]) => {
  const ids = [...new Set(commanderIds)].sort((a, b) => a - b);
  return `${ids[0] ?? 0}:${ids[1] ?? 0}`;
};

export const seedFor = (seed: number, salt: string, id: string) => Math.floor(stableUnit(`${seed}:${salt}:${id}`) * UINT32_RANGE);
/** Decks players built: every source but TopDeck's tournament lists. The gate and v2's fit read only these (T116). */
export const isPlayerSource = (source: string) => source !== TOPDECK_SOURCE;
export const isPlayerDeck = (deck: Pick<EvalDeck, 'source'>) => isPlayerSource(deck.source);
export const mean = (xs: readonly number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

/** Call it inside `fromOneMoment` with the settings it is graded on: decks, cards and EDHREC's pages belong together. */
export async function loadData(sql: Sql, config: CorpusConfig): Promise<Data> {
  const catalog = await loadCatalog(sql);
  const [details, roleRows, targetsRow, pages, snapshot, stapleRows, landEntry] = await Promise.all([
    sql<
      {
        id: number;
        oracle_id: string;
        type_line: string;
        mana_value: number;
        mana_cost: string | null;
        game_changer: boolean;
        produced_mana: string[] | null;
        fetchable_mana: string[] | null;
        fetchable_basic_only: boolean | null;
        layout: string | null;
      }[]
    >`
      select id, oracle_id, type_line, mana_value, mana_cost, game_changer, produced_mana, fetchable_mana, fetchable_basic_only, layout
      from public.cards where deleted_at is null
    `,
    sql<{ card_id: number; role_id: string }[]>`select card_id, role_id::text as role_id from public.card_roles`,
    sql<{ value: { roles?: { tagId?: unknown; label?: unknown; target?: unknown }[] } }[]>`
      select value from public.app_config where key = 'deck_role_targets'
    `,
    loadEdhrecHeaders(sql).then(({ headers }) => loadEdhrecPages(sql, headers)),
    sql<{ month: string | null }[]>`select to_char(max(fetched_at), 'YYYY-MM') as month from corpus.edhrec_commanders`,
    sql<{ card_id: number; staple_score: number }[]>`select card_id, staple_score from public.card_stats`,
    loadLandEntry(sql),
  ]);
  const staples = new Map(stapleRows.map((r) => [r.card_id, r.staple_score]));

  const cards = new Map<number, RankCard>();
  const nonland = new Set<number>();
  const gameChangers = new Set<number>();
  const facts = new Map<number, CardFacts>();
  const mana = new Map<number, ManaFields>();
  for (const d of details) {
    const c = catalog.get(d.id);
    if (!c) continue;
    mana.set(d.id, manaFieldsOf(d));
    const summary: CardSummary = {
      id: d.id as CardId,
      oracleId: d.oracle_id as OracleId,
      name: c.name,
      slug: c.slug,
      manaValue: d.mana_value,
      manaCost: d.mana_cost ?? '',
      typeLine: d.type_line,
      colorIdentity: maskToIdentity(c.colorIdentity),
      images: null,
      gameChanger: d.game_changer,
      keywords: [],
      price: null,
    };
    cards.set(d.id, { summary, colorIdentity: c.colorIdentity, legal: c.legal, isBasicLand: c.isBasicLand });
    if (!isFrontLand(d.type_line)) nonland.add(d.id);
    if (d.game_changer) gameChangers.add(d.id);
    facts.set(d.id, { identity: c.colorIdentity, releaseMonth: c.releaseMonth });
  }

  const roles = new Map<number, string[]>();
  for (const r of roleRows) roles.set(r.card_id, [...(roles.get(r.card_id) ?? []), r.role_id]);
  const roleTargets = (targetsRow[0]?.value.roles ?? []).flatMap((r): RoleTarget[] =>
    typeof r.tagId === 'string' && typeof r.label === 'string' && typeof r.target === 'number'
      ? [{ roleId: r.tagId, label: r.label, target: r.target }]
      : [],
  );

  const basicByName = new Map(Object.entries(BASIC_LAND_NAMES).map(([colour, name]) => [name, colour as BasicColour]));
  const basics = new Map<BasicColour, RankCard>();
  for (const c of cards.values()) {
    const colour = c.isBasicLand ? basicByName.get(c.summary.name) : undefined;
    if (colour) basics.set(colour, c);
  }

  // Every source and every copy: which decks an arm counts, and which copy of a cross-posted deck, depends on the
  // sources its settings count (`countedDecks`).
  const decks: EvalDeck[] = [];
  const declaredBrackets = new Map<string, number>();
  for await (const deck of loadCorpusDecks(sql)) {
    const resolved = resolveDeck(deck, catalog, config);
    if (!resolved.ok) continue;
    const id = `${deck.source}:${deck.sourceDeckId}`;
    if (deck.declaredBracket !== null && deck.declaredBracket !== undefined) declaredBrackets.set(id, deck.declaredBracket);
    decks.push({
      id,
      source: deck.source,
      sourceDeckId: deck.sourceDeckId,
      key: resolved.deck.key,
      commanderIds: resolved.deck.commanders.map((c) => c.id),
      identity: resolved.deck.identity,
      month: resolved.deck.month,
      cardIds: [...resolved.deck.cardIds],
      ...(deck.appPlacedIds?.length ? { appPlacedIds: [...deck.appPlacedIds] } : {}),
      basicLands: deck.basicLands,
      contentHash: deck.contentHash,
    });
  }
  return {
    catalog,
    cards,
    nonland,
    gameChangers,
    facts,
    roles,
    roleTargets,
    decks,
    pages,
    edhrecMonth: snapshot[0]?.month ?? null,
    declaredBrackets,
    basics,
    staples,
    mana,
    landEntry,
  };
}

/**
 * The decks from the sources `counts` takes, a deck posted on two of them once: the first copy by id order keeps its
 * source, as `tallyDecks` counts them. Copies on one site are different players' decks (an unchanged precon), and each
 * counts.
 */
export function acrossSources(decks: readonly EvalDeck[], counts: (source: string) => boolean): EvalDeck[] {
  const firstSource = new Map<string, string>();
  return decks.filter((d) => {
    if (!counts(d.source)) return false;
    const seen = firstSource.get(d.contentHash);
    if (seen === undefined) firstSource.set(d.contentHash, d.source);
    return seen === undefined || seen === d.source;
  });
}

/**
 * The decks an arm under this config trains on, as the precompute would count them: the sources it counts
 * (`uncountedSources`), then each cross-posted deck once among those. With TopDeck off, an Archidekt copy of a TopDeck
 * deck counts.
 */
export function countedDecks(decks: readonly EvalDeck[], config: Pick<CorpusConfig, 'countTopdeckDecks'>): EvalDeck[] {
  const skipped = new Set(uncountedSources(config));
  return acrossSources(decks, (source) => !skipped.has(source));
}

/**
 * The deck that decides a deck's side of a split: for a copy of a deck posted first on another site, that first copy
 * (by id order); otherwise the deck itself. A cross-posted deck then lands on one side whichever sources an arm counts,
 * so no arm trains on a copy of a deck it is graded on. Copies on one site split on their own, as different decks.
 */
export function splitDeckOf(decks: readonly EvalDeck[]): (deck: EvalDeck) => EvalDeck {
  const first = new Map<string, EvalDeck>();
  for (const d of decks) if (!first.has(d.contentHash)) first.set(d.contentHash, d);
  return (deck) => {
    const f = first.get(deck.contentHash);
    return f && f.source !== deck.source ? f : deck;
  };
}

/** Decks per source, largest first, as "archidekt 1,234, user 5". */
export function decksBySource(decks: readonly EvalDeck[]): string {
  const counts = new Map<string, number>();
  for (const d of decks) counts.set(d.source, (counts.get(d.source) ?? 0) + 1);
  return [...counts]
    .sort(([, a], [, b]) => b - a)
    .map(([source, n]) => `${source} ${n.toLocaleString('en-US')}`)
    .join(', ');
}

/**
 * Per-key counts as the evaluation makes them: the precompute's own (`KeyAggregate`), cards packed per bracket band and
 * counted only from their first-printing month.
 */
export type EvalAggregate = KeyAggregate;

/**
 * Per-key counts from these decks, counted as `tallyDecks` counts them (`countDeck`), each deck in its bracket's band.
 * `cedhDecks` are the training side's TopDeck decks, counted or not: each adds to its key's cedh group alone
 * (`countCedhDeck`, T139), and only to a key the counted decks hold, as in the tally.
 */
export function aggregate(
  decks: readonly EvalDeck[],
  data: Data,
  brackets: BracketData,
  cedhDecks: readonly EvalDeck[] = [],
): Map<string, EvalAggregate> {
  const out = new Map<string, EvalAggregate>();
  for (const d of decks) {
    let a = out.get(d.key);
    if (!a)
      out.set(
        d.key,
        (a = emptyAggregate(
          d.commanderIds.map((id) => data.catalog.get(id) as CatalogCard),
          d.identity,
        )),
      );
    countDeck(a, d.key, d, estimateDeck(d, data, brackets), data.catalog, data.roles);
  }
  for (const d of cedhDecks) {
    const a = out.get(d.key);
    if (a) countCedhDeck(a, d, data.catalog, data.roles);
  }
  return out;
}

/** The TopDeck decks among these, for the cedh group (`aggregate`). */
export const topdeckDecks = (decks: readonly EvalDeck[]): EvalDeck[] => decks.filter((d) => d.source === TOPDECK_SOURCE);

/**
 * Keys and the baseline from per-key counts. A simulation that changes one commander's decks passes the full training's
 * baseline (one commander's decks barely move it) and what was sorted from it, which skips the costly part.
 */
export function buildTraining(
  aggregates: Map<string, EvalAggregate>,
  data: Data,
  reuse?: Pick<Training, 'baseline' | 'identityMonths' | 'bandsWith' | 'identityBands' | 'globalBandDecks' | 'baselineOrder' | 'plantable'>,
): Training {
  const keys: CorpusKey[] = [];
  const keyByIndex = new Map<number, string>();
  const keysByCommander = new Map<number, CorpusKey[]>();
  for (const [key, a] of aggregates) {
    const k: CorpusKey = {
      id: keys.length,
      commander1: a.commanders[0]?.id ?? 0,
      commander2: a.commanders[1]?.id ?? null,
      identity: a.identity,
      deckCount: a.decks,
      deckMonths: a.months,
    };
    keyByIndex.set(k.id, key);
    keys.push(k);
    for (const id of a.commanders.map((c) => c.id)) keysByCommander.set(id, [...(keysByCommander.get(id) ?? []), k]);
  }
  if (reuse) {
    const { baseline, identityMonths: months, bandsWith, identityBands: bands, globalBandDecks, baselineOrder: order, plantable } = reuse;
    return {
      aggregates,
      keys,
      keyByIndex,
      keysByCommander,
      baseline,
      identityMonths: months,
      bandsWith,
      identityBands: bands,
      globalBandDecks,
      baselineOrder: order,
      plantable,
    };
  }
  // The baseline and the global band counts as the precompute writes them (card_global_stats, corpus_identity_stats).
  const { decksWith, bandsWith } = globalCardCounts(aggregates);
  const monthsList = identityMonths(aggregates);
  const bandsByIdentity = identityBands(aggregates);
  const baseline = new Map(
    globalStatRows(decksWith, monthsList, data.catalog).map((r) => [
      r.card_id,
      { rate: r.rate, decksWith: r.decks_with, eligibleDecks: r.eligible_decks },
    ]),
  );
  return {
    aggregates,
    keys,
    keyByIndex,
    keysByCommander,
    baseline,
    identityMonths: new Map(monthsList.map((m, identity) => [identity, m])),
    bandsWith,
    identityBands: bandsByIdentity,
    globalBandDecks: sumBracketBands(bandsByIdentity),
    baselineOrder: new Map(),
    plantable: new Map(),
  };
}

export const eligibleCandidate = (card: RankCard | undefined, mask: number) =>
  card !== undefined && card.legal && !card.isBasicLand && (card.colorIdentity & ~mask) === 0;

/** The colours' most played cards, best first: the pool for a commander whose decks earn no share yet. */
export function baselineOrder(training: Training, mask: number, data: Data): number[] {
  let order = training.baselineOrder.get(mask);
  if (!order) {
    order = [...training.baseline.entries()]
      .filter(([id]) => eligibleCandidate(data.cards.get(id), mask))
      .sort((a, b) => b[1].rate - a[1].rate || (data.catalog.get(a[0])?.name ?? '').localeCompare(data.catalog.get(b[0])?.name ?? ''))
      .map(([id]) => id);
    training.baselineOrder.set(mask, order);
  }
  return order;
}

/**
 * Popular nonland cards inside a colour identity, drawn by how many training decks run them: what the cut test plants
 * and the collection test's player owns besides the hidden cards. One list per identity, each deck's own cards left out
 * at the draw.
 */
function plantableFor(training: Training, mask: number, data: Data): WeightedSampler<number> {
  let sampler = training.plantable.get(mask);
  if (!sampler) {
    sampler = weightedSampler(
      [...training.baseline.keys()].filter((id) => data.nonland.has(id) && eligibleCandidate(data.cards.get(id), mask)),
      (id) => training.baseline.get(id)?.decksWith ?? 0,
    );
    training.plantable.set(mask, sampler);
  }
  return sampler;
}

/**
 * A commander set's play rates and candidates, the way the precompute worker and the request build them: sources by
 * `pickCorpusSources`, counts per card over the sources at their weights, rates from counts and the baseline, and the
 * pool ordered by `pool_score` (or the colours' most played cards while its decks earn no share).
 */
export function setModel(commanderIds: readonly number[], training: Training, settings: Settings, data: Data): SetModel {
  const ids = [...new Set(commanderIds)].sort((a, b) => a - b);
  const involved = [...new Set(ids.flatMap((id) => training.keysByCommander.get(id) ?? []))].sort((a, b) => a.id - b.id);
  const picked = pickCorpusSources(ids, involved, settings.corpus);
  const mask = ids.reduce((m, id) => m | (data.catalog.get(id)?.colorIdentity ?? 0), 0);
  const pooled = picked.borrowedDeckCount > 0;
  // The EDHREC prior (T061), as the precompute worker applies it: off when the cap is 0, and not for a pair no key knows.
  const scored = ids.length === 1 || training.aggregates.has(ids.join(':'));
  const pageRows = settings.corpus.edhrecPriorCap > 0 && scored ? (data.pages.get(setKeyOf(ids)) ?? null) : null;
  const page = pageRows?.page ?? null;

  const sums = new Map<number, RowSums>();
  // Band counts at the sources' weights, as precompute-scores sums them into commander_card_scores.band_decks_with.
  const bandSums = new Map<number, BracketBandCounts>();
  const roleTotals: Record<string, number> = {};
  const curveTotals: Record<string, number> = {};
  let landTotal = 0;
  let basicTotal = 0;
  // Decks of sources with no profiled deck (T135): their land counts are unknown, and the request's average skips them.
  let unprofiledDecks = 0;
  for (const source of picked.sources) {
    const a = training.aggregates.get(training.keyByIndex.get(source.id) ?? '');
    if (!a) continue;
    // A key's shape sums its profiled decks only (T135), and the app weights its averages by the key's whole deck count.
    // With every deck profiled the weight is the source's own, to the last bit.
    const shapeWeight = a.profiled === a.decks ? source.weight : a.profiled > 0 ? (source.weight * a.decks) / a.profiled : 0;
    if (a.profiled === 0) unprofiledDecks += source.deckCount * source.weight;
    landTotal += a.lands * shapeWeight;
    basicTotal += a.basicLands * shapeWeight;
    for (const [role, n] of Object.entries(a.roleCounts)) roleTotals[role] = (roleTotals[role] ?? 0) + n * shapeWeight;
    for (const [bucket, n] of Object.entries(a.curveCounts)) curveTotals[bucket] = (curveTotals[bucket] ?? 0) + n * shapeWeight;
    for (const [card, packed] of a.cards) {
      const bands = cardBands(a, card, packed);
      const dw = bands[0] + bands[1] + bands[2];
      const eligible = Math.max(decksSinceRelease(a.months, data.facts.get(card)?.releaseMonth ?? null), dw);
      const sum = sums.get(card) ?? { decksWith: 0, tooEarly: 0 };
      sum.decksWith += source.weight * dw;
      sum.tooEarly += source.weight * (source.deckCount - eligible);
      sums.set(card, sum);
      const bandSum = bandSums.get(card) ?? noBands();
      for (let b = 0; b < bands.length; b++) bandSum[b] = (bandSum[b] ?? 0) + source.weight * (bands[b] ?? 0);
      bandSums.set(card, bandSum);
    }
  }

  if (pageRows) for (const cardId of pageRows.listings.keys()) if (!sums.has(cardId)) sums.set(cardId, { decksWith: 0, tooEarly: 0 });
  const priorFor = (cardId: number, baselineRate: number) =>
    cardPrior(page, pageRows?.listings.get(cardId) ?? null, baselineRate, settings.corpus);

  const totalsMemo = new Map<string, SourceDeckTotals>();
  const countsFor = (cardId: number) => {
    const f = data.facts.get(cardId) ?? { identity: 0, releaseMonth: null };
    const memoKey = `${f.identity}:${f.releaseMonth ?? ''}`;
    let totals = totalsMemo.get(memoKey);
    if (!totals) {
      totals = sourceDeckTotals(picked.sources, f);
      totalsMemo.set(memoKey, totals);
    }
    return countsFromTotals(totals, sums.get(cardId) ?? { decksWith: 0, tooEarly: 0 });
  };
  const baselineFor = (cardId: number): BaselineCounts =>
    training.baseline.get(cardId) ?? {
      rate: 0,
      decksWith: 0,
      eligibleDecks: identityBaselineDecks(training.identityMonths, data.facts.get(cardId) ?? { identity: 0, releaseMonth: null }),
    };
  // A derived pair's stored pool stops at pairPoolDepth eligible cards (T070): what a collection holds below that isn't seen.
  const derived = isDerivedPair(ids.length, picked, settings.pairPoolDepth);
  const depth = derived ? settings.pairPoolDepth : undefined;
  // The set's band counts as serving_cards returns them: none for a derived pair or a pair no key knows (neither has
  // score rows) or a card with no score row; a card only the EDHREC page lists has a row with no decks.
  const setBands = (cardId: number): BracketBandCounts | null =>
    derived || !scored || !sums.has(cardId) ? null : (bandSums.get(cardId) ?? noBands());
  const ratesMemo = new Map<number, CardPlayRates>();
  const rates = (cardId: number): CardPlayRates => {
    let r = ratesMemo.get(cardId);
    if (!r) {
      const baseline = baselineFor(cardId);
      r = {
        ...servedCardRates(countsFor(cardId), baseline, settings.corpus, pooled, priorFor(cardId, baseline.rate)),
        bandDecksWith: setBands(cardId),
        globalBandDecksWith: training.bandsWith.get(cardId) ?? null,
        releaseMonth: data.facts.get(cardId)?.releaseMonth ?? null,
      };
      ratesMemo.set(cardId, r);
    }
    return r;
  };

  const useCommander = commanderShare(picked.effectiveDeckCount + pageEvidence(page, settings.corpus), settings.corpus) > 0;
  const ordered = useCommander
    ? [...sums.keys()]
        .filter((id) => eligibleCandidate(data.cards.get(id), mask))
        .map((id) => ({
          id,
          score: addPoolScore(
            countsFor(id),
            Math.fround(baselineFor(id).rate),
            settings.corpus.shrinkAlpha,
            settings.scoring.corpus,
            priorFor(id, baselineFor(id).rate),
          ),
        }))
        .sort((a, b) => b.score - a.score || (data.catalog.get(a.id)?.name ?? '').localeCompare(data.catalog.get(b.id)?.name ?? ''))
        .map((e) => e.id)
        .slice(0, depth)
    : baselineOrder(training, mask, data);

  // With every source profiled, the effective deck count itself, to the last bit.
  const landDecks = unprofiledDecks > 0 ? picked.effectiveDeckCount - unprofiledDecks : picked.effectiveDeckCount;
  const perDeck = (totals: Record<string, number>) =>
    Object.fromEntries(Object.entries(totals).map(([k, total]) => [k, total / Math.max(picked.effectiveDeckCount, 1)]));
  // EDHREC's profiles for the set's page (T062), whenever it has one; the scoring decides whether they count.
  const profilePage = data.pages.get(setKeyOf(ids));
  const profiles = profilePage
    ? scaledPrior(edhrecProfiles(profilePage, data.roles, data.catalog), settings.scoring.skeleton.typicalNonlandCards)
    : null;
  const groups = sourcesGroups(picked.sources, (keyId) => {
    const a = training.aggregates.get(training.keyByIndex.get(keyId) ?? '');
    return a ? keyGroupStats(a) : [];
  });
  return {
    groups,
    ownDeckCount: picked.ownDeckCount,
    borrowedDeckCount: picked.borrowedDeckCount,
    corpus: {
      settings: settings.corpus,
      confidence: sourcesConfidence(picked, settings.corpus),
      effectiveDeckCount: picked.effectiveDeckCount,
      roleProfile: perDeck(roleTotals),
      curveProfile: perDeck(curveTotals),
      landCount: landDecks > 0 ? landTotal / landDecks : null,
      basicLandCount: landDecks > 0 ? basicTotal / landDecks : null,
      // As the request sums commander_stats.bracket_counts over the sources, and corpus_identity_stats over identities.
      bandDeckCounts: sourcesBandCounts(
        picked.sources,
        (keyId) => training.aggregates.get(training.keyByIndex.get(keyId) ?? '')?.bands ?? null,
      ),
      globalBandDeckCounts: training.globalBandDecks,
      identityBandDeckCounts: training.identityBands,
      prior:
        profiles && profilePage
          ? { roles: profiles.roles, curve: profiles.curve, evidence: pageEvidence(profilePage.page, settings.corpus) }
          : null,
      ...(settings.scoring.corpus.bandTargets ? { groups } : {}),
    },
    mask,
    ordered,
    colours: baselineOrder(training, mask, data),
    rates,
    affinityFor: (deckIds, neighbours, eligible) => {
      if (!training.pairs) return null;
      const key = ids.join(':');
      const lifts = { own: training.aggregates.has(key) ? training.pairs.ownFor(key) : EMPTY_PMI, global: training.pairs.global };
      const keyCards = training.aggregates.get(key)?.cards;
      const weights = new Map(
        deckIds.map((id) => {
          const r = rates(id);
          return [id, { rate: r.commanderRate?.inclusion ?? r.baseline, keyDecks: decksWithOf(keyCards?.get(id) ?? 0) }] as const;
        }),
      );
      return { lifts, weights, neighbours: neighbours > 0 ? pairNeighbours(deckIds, lifts, neighbours, eligible) : [] };
    },
  };
}

const EMPTY_PMI: PmiIndex = new Map();
const pmiOf = (rows: readonly PairRow[]) => pmiIndex(rows.map((r) => [r.cardA, r.cardB, r.lift] as const));

/**
 * Card pairs counted from training decks, as the precompute worker counts them from all of them: through the cards
 * players chose (`corpus.counted_card_ids` there, `countedCardIds` here).
 */
export function trainingPairs(
  train: readonly EvalDeck[],
  trainingDecks: Map<string, EvalDeck[]>,
  data: Data,
  settings: PairSettings,
): NonNullable<Training['pairs']> {
  const global = pmiOf(
    globalPairs(
      train.map((d) => ({ cardIds: countedCardIds(d), identity: d.identity })),
      (id) => data.catalog.get(id)?.colorIdentity ?? 0,
      settings,
    ),
  );
  // One commander's index at a time: the held-out decks are graded commander by commander (see run), and keeping every
  // commander's index ran a 212k-deck corpus out of heap (T083).
  let own: { key: string; index: PmiIndex } | null = null;
  const releaseMonth = (id: number) => data.facts.get(id)?.releaseMonth ?? null;
  return {
    global,
    ownFor: (key) => {
      if (own?.key !== key) {
        const decks = (trainingDecks.get(key) ?? []).map((d) => (hasAppPlaced(d) ? { ...d, cardIds: [...countedCardIds(d)] } : d));
        own = { key, index: pmiOf(keyPairs(decks, releaseMonth, settings)) };
      }
      return own.index;
    },
  };
}

/**
 * What a graded deck's player asks for: the bracket estimated from the cards the deck shows (our ruling, never a
 * declared one; T114), and the month a card's age is taken against, the deck's own (the app's is the current month).
 */
export interface Asked {
  /** Repair uses Fix scoring and never gates Add pairs. */
  repair?: boolean;
  bracket: Bracket;
  /**
   * The Tournament (cEDH) switch (v49): on for a TopDeck deck only, which is tournament play by its source (our ruling,
   * as its bracket 5 is), so it reads the cEDH group's rates as a player asking for tournament play would.
   */
  competitive?: boolean;
  month: string;
  /**
   * The deck's EASE scores for a v4 learned ranker (T125 Task 7b, evaluation only): a context for the visible cards and
   * the candidates being ranked (the neutral input of a card outside the model reads their scores).
   */
  easeFor?: ((visible: readonly number[], candidates: readonly number[]) => EaseContext | null) | null;
}

/** A held-out deck asks for the bracket of its visible cards, in the month it was last updated. */
export const askedFor = (deck: EvalDeck, visible: readonly number[], data: Data, brackets: BracketData): Asked => ({
  bracket: estimateDeck({ ...deck, cardIds: [...visible] }, data, brackets),
  ...(deck.source === TOPDECK_SOURCE ? { competitive: true } : {}),
  month: deck.month,
});

export const contextFor = (
  deck: EvalDeck,
  cards: readonly number[],
  bracket: Bracket,
  owned?: readonly number[],
  competitive?: boolean,
): RecContext => ({
  deck: {
    commanders: deck.commanderIds as CardId[],
    cards: cards.map((cardId) => ({ cardId: cardId as CardId, quantity: 1, section: 'main' as const })),
  },
  bracket,
  ...(competitive ? { competitive } : {}),
  bracketSource: 'inferred',
  includeGameChangers: true,
  ownership: owned ? { kind: 'session', catalogEpoch: 'eval', ownedCardIds: owned as CardId[] } : null,
  ...(owned ? { ownershipMode: 'only' as const } : {}),
});

/** The adds for a deck as one list of card ids, best first, every category together. */
const rankedAdds = (
  deck: EvalDeck,
  visible: readonly number[],
  model: SetModel,
  settings: Settings,
  data: Data,
  asked: Asked,
  owned?: ReadonlySet<number>,
): number[] => suggestedAdds(deck, visible, model, settings, data, asked, owned).map((s) => s.card.id as number);

/**
 * A collection's pool: the commander's cards it holds, then the colours' cards it holds, each list up to `limit`, as
 * serving_add_pool returns them with p_owned.
 */
export function collectionPool(
  ordered: readonly number[],
  colours: readonly number[],
  owned: ReadonlySet<number>,
  exclude: ReadonlySet<number>,
  limit: number,
): number[] {
  const pick = (order: readonly number[]) => order.filter((id) => !exclude.has(id) && owned.has(id)).slice(0, limit);
  return [...new Set([...pick(ordered), ...pick(colours)])];
}

/**
 * The adds for a deck as one list, best first, every category together, from the cards it could have run in the month
 * asked (`couldHaveRun`).
 */
export function suggestedAdds(
  deck: EvalDeck,
  visible: readonly number[],
  model: SetModel,
  settings: Settings,
  data: Data,
  asked: Asked,
  owned?: ReadonlySet<number>,
): AddSuggestion[] {
  const taken = new Set([...deck.commanderIds, ...visible]);
  const scoring = settings.deckScoring ?? settings.scoring;
  // Only cards the deck could have run in the month asked (T120): a card printed later was never passed over.
  const printed = (id: number) => couldHaveRun(data.facts.get(id)?.releaseMonth ?? null, asked.month);
  const poolIds = owned
    ? collectionPool(model.ordered, model.colours, new Set([...owned].filter(printed)), taken, ADD_POOL_SIZE)
    : model.ordered.filter((id) => !taken.has(id) && printed(id)).slice(0, ADD_POOL_SIZE);
  const affinity = model.affinityFor(
    visible,
    settings.scoring.affinity.neighbours,
    (id) => !taken.has(id) && printed(id) && eligibleCandidate(data.cards.get(id), model.mask),
  );
  const scoredIds = [...poolIds, ...(affinity?.neighbours ?? [])];
  const cards = new Map(scoredIds.flatMap((id) => (data.cards.has(id) ? [[id, data.cards.get(id) as RankCard] as const] : [])));
  const rates = new Map(scoredIds.map((id) => [id, model.rates(id)]));
  const roles = new Map([...scoredIds, ...visible].map((id) => [id, data.roles.get(id) ?? []]));
  const { groups } = rankAdds({
    context: contextFor(deck, visible, asked.bracket, owned ? [...owned] : undefined, asked.competitive),
    poolIds,
    cards,
    rates,
    deckRates:
      !asked.repair && scoring.affinity.addPairGatePlayedMin !== undefined ? new Map(visible.map((id) => [id, model.rates(id)])) : null,
    roles,
    corpus: model.corpus,
    roleTargets: data.roleTargets,
    roleTags: new Map(),
    ownedBoost: 0,
    scoring,
    deckCards: new Map(visible.flatMap((id) => (data.cards.has(id) ? [[id, data.cards.get(id) as RankCard] as const] : []))),
    affinity,
    availability: owned ? availability({ owned: new Map([...owned].map((id) => [id, 1])), builtDecks: [] }, new Map()) : null,
    staples: data.staples,
    limitPerCategory: ALL_CATEGORIES,
    month: asked.month,
    ...(asked.easeFor ? { easeFor: (candidates: readonly number[]) => asked.easeFor?.(visible, candidates) ?? NO_EVAL_EASE } : {}),
  });
  return (
    groups
      .flatMap((g) => g.suggestions)
      // As the journey deals them: equal scores, the wider staple first (T083).
      .sort((a, b) => b.score.total - a.score.total || byStaple(a.score, b.score))
  );
}

/** One ranking's grade on a deck, in the neighbours section. */
interface ArmGrade {
  recall: number;
  hits: number;
  stapleHits: number;
}

interface DeckResult {
  commanderKey: string;
  /** The bracket the deck asks for, estimated from its visible cards: the same in every arm. */
  bracket: Bracket;
  addRecall: number;
  /** Recall over the hidden cards that aren't staples; null when every hidden card is one. */
  deepRecall: number | null;
  addHits: number;
  stapleHits: number;
  cutPrecision: number;
  collectionRecall: number;
  /** The neighbours section's rankings by name; null when the run leaves it out. */
  arms: Map<string, ArmGrade> | null;
}

/**
 * The neighbours section's rankings for one deck: today's; then for each neighbour count, the vote of the commander's
 * most similar training decks with near-copies of this deck skipped (today's list after it, once the vote runs out),
 * the same vote with copies kept, and the guarded vote fused with today's list by reciprocal rank.
 */
function neighbourArms(
  deck: EvalDeck,
  visible: readonly number[],
  today: readonly number[],
  index: NeighbourIndex,
  grade: (ranked: readonly number[]) => ArmGrade,
): Map<string, ArmGrade> {
  const taken = new Set([...deck.commanderIds, ...visible]);
  const most = Math.max(...NEIGHBOUR_COUNTS);
  const guarded = nearestDecks(index, visible, most, { cards: deck.cardIds, jaccard: NEAR_DUPLICATE_JACCARD });
  const raw = nearestDecks(index, visible, most);
  const thenToday = (vote: readonly number[]) => {
    const voted = new Set(vote);
    return [...vote, ...today.filter((id) => !voted.has(id))];
  };
  const arms = new Map<string, ArmGrade>([[TODAY_ARM, grade(today)]]);
  for (const k of NEIGHBOUR_COUNTS) {
    const vote = neighbourVotes(index, guarded.slice(0, k), taken);
    arms.set(`vote ${k}`, grade(thenToday(vote)));
    arms.set(`vote ${k}, copies kept`, grade(thenToday(neighbourVotes(index, raw.slice(0, k), taken))));
    arms.set(`blend ${k}`, grade(fuseRanks([today, vote])));
  }
  return arms;
}

/**
 * Grades one held-out deck: adds, then cuts and collection mode where the run asks for them (adds alone for a
 * simulation). Null when it has too few nonland cards to hide.
 */
function gradeDeck(
  deck: EvalDeck,
  model: SetModel,
  training: Training,
  settings: Settings,
  data: Data,
  brackets: BracketData,
  addsOnly = false,
  clock: Clock = NO_CLOCK,
  /** The commander's training decks, for the neighbours section; null leaves it out. */
  neighbours: NeighbourIndex | null = null,
  easeFor: Asked['easeFor'] = null,
): DeckResult | null {
  const e = settings.eval;
  const nonland = deck.cardIds.filter((id) => data.nonland.has(id));
  if (nonland.length < e.hiddenCards) return null;
  const hidden = sample(nonland, e.hiddenCards, seededRandom(seedFor(e.seed, HIDE_SALT, deck.id)));
  const hiddenSet = new Set(hidden);
  const visible = deck.cardIds.filter((id) => !hiddenSet.has(id));

  const asked = { ...askedFor(deck, visible, data, brackets), easeFor };
  const adds = clock.time('adds', () => rankedAdds(deck, visible, model, settings, data, asked));
  const top = adds.slice(0, e.recallAt);
  const hits = top.filter((id) => hiddenSet.has(id));
  const isStaple = (id: number) => (training.baseline.get(id)?.rate ?? 0) >= e.stapleBaselineRate;
  const stapleHits = hits.filter(isStaple).length;
  const addRecall = recallAt(adds, hiddenSet, e.recallAt);
  const deepHidden = new Set(hidden.filter((id) => !isStaple(id)));
  const deepRecall = deepHidden.size > 0 ? recallAt(adds, deepHidden, e.recallAt) : null;
  const grade = (ranked: readonly number[]): ArmGrade => {
    const armHits = ranked.slice(0, e.recallAt).filter((id) => hiddenSet.has(id));
    return { recall: recallAt(ranked, hiddenSet, e.recallAt), hits: armHits.length, stapleHits: armHits.filter(isStaple).length };
  };
  const arms = neighbours ? clock.time('neighbours', () => neighbourArms(deck, visible, adds, neighbours, grade)) : null;
  const wantCuts = !addsOnly && settings.sections.has('cuts');
  const wantCollection = !addsOnly && settings.sections.has('collection');

  // Popular cards from other commanders' decks, inside the identity, that this deck doesn't run.
  const inDeck = [...deck.commanderIds, ...deck.cardIds];
  const drawPopular = (count: number, salt: string) =>
    plantableFor(training, model.mask, data).draw(inDeck, count, seededRandom(seedFor(e.seed, salt, deck.id)));

  // Cuts: plant some of them.
  const cutPrecision = !wantCuts
    ? 0
    : clock.time('cuts', () => {
        const planted = drawPopular(e.injectedCuts, PLANT_SALT);
        const cutDeck = [...deck.cardIds, ...planted];
        const cutCards = new Map(cutDeck.flatMap((id) => (data.cards.has(id) ? [[id, data.cards.get(id) as RankCard] as const] : [])));
        for (const id of deck.commanderIds) if (data.cards.has(id)) cutCards.set(id, data.cards.get(id) as RankCard);
        const cuts = rankCuts({
          context: contextFor(deck, cutDeck, asked.bracket),
          cards: cutCards,
          rates: new Map(cutDeck.map((id) => [id, model.rates(id)])),
          roles: new Map(cutDeck.map((id) => [id, data.roles.get(id) ?? []])),
          corpus: model.corpus,
          roleTargets: data.roleTargets,
          scoring: settings.scoring,
          availability: null,
          affinity: settings.scoring.affinity.lowAffinityCuts ? model.affinityFor(cutDeck, 0, () => false) : null,
          limit: e.cutPrecisionAt,
        });
        return precisionAt(
          cuts.suggestions.map((s) => s.card.id as number),
          new Set(planted),
          e.cutPrecisionAt,
        );
      });

  // Collection mode: the player owns the hidden cards and a popular sample of others.
  const collectionRecall = !wantCollection
    ? 0
    : clock.time('collection', () => {
        const owned = new Set([...hidden, ...drawPopular(e.collectionExtraCards, OWN_SALT)]);
        return recallAt(rankedAdds(deck, visible, model, settings, data, asked, owned), hiddenSet, e.recallAt);
      });

  return {
    commanderKey: deck.key,
    bracket: asked.bracket,
    addRecall,
    addHits: hits.length,
    stapleHits,
    cutPrecision,
    collectionRecall,
    arms,
    deepRecall,
  };
}

/** A build graded against one held-out deck (T063). */
export interface BuildGrade {
  /** Share of the deck's non-basic cards the build holds. */
  overlap: number;
  /** Lands (basics included), basic lands, and cards per tracked role: how far the build is off the deck. */
  landError: number;
  basicError: number;
  roleError: number;
}

export interface Built {
  /** The candidates the build chose from, in pool order. */
  poolIds: number[];
  nonbasic: Set<number>;
  lands: number;
  basics: number;
  roles: Map<string, number>;
  /** The mean score total of the nonland cards the build picked, as it scored them at the pick; 0 with none. */
  meanScore?: number;
  /** Each picked nonland card's score at the pick (T122's pairing-only check). */
  scores?: Map<number, ScoreBreakdown>;
  /** Slots the collection left open. */
  open?: number;
}

/** What the collection Build levers add (T122, evaluation only). */
export interface BuildOptions {
  powerLimit?: Parameters<typeof buildDeck>[0]['powerLimit'];
  /** The Tournament (cEDH) switch (v49): at bracket 5, the cEDH group's rates and its most played cards in the pool. */
  competitive?: boolean;
  /** How far role quotas fill (`BuildInput.roleFill`). */
  roleFill?: 'target' | 'lowEdge';
  /** false: the build reads no pairs, own or global, whatever the scorer (the rebuild test's no-pair build, T145). */
  pairs?: boolean;
  /**
   * Deck stats' targets, as the app passes them (`BuildInput.statTargets`): Build then fills card types and the curve
   * toward them. Without them it fills roles and lands only.
   */
  statTargets?: StatTargets;
  /** Which lands enter tapped (`BuildInput.landEntry`, T144), as the app serves them. */
  landEntry?: LandEntry;
  /** Each card's grade inputs under the commanders (`BuildInput.gradeInputs`, T131): a v5 learned row reads them. */
  gradeInputs?: GradeInputsOf;
}

/**
 * A deck built for a commander set and a bracket under one training, as the app builds one: the pool in pool order, the
 * combos among its cards, the pairs and weights for them. Every card is available, or with `owned` only the
 * collection's (one copy each, basics free), from its pool (`collectionPool`) as `getBuild` reads it with no fill.
 */
export function buildFor(
  commanderIds: readonly number[],
  bracket: Bracket,
  model: SetModel,
  settings: Settings,
  data: Data,
  brackets: BracketData,
  /** The month cards' ages are taken against (a v2 learned ranker reads it), and the pool's cutoff (`couldHaveRun`). */
  month: string,
  owned?: ReadonlySet<number>,
  options: BuildOptions = {},
): Built & {
  estimate: Bracket;
  winPlan: ReturnType<typeof buildDeck>['winPlan'];
  basicCards: { name: string; quantity: number }[];
  /** The basic lands by card id, for a tally of the build (the Build checklist, T142). */
  basicEntries: { id: number; quantity: number }[];
} {
  const commanders = new Set(commanderIds);
  // Only cards printed by `month` (T120), as `suggestedAdds` deals them.
  const printed = (id: number) => couldHaveRun(data.facts.get(id)?.releaseMonth ?? null, month);
  const poolIds = owned
    ? collectionPool(model.ordered, model.colours, new Set([...owned].filter(printed)), commanders, ADD_POOL_SIZE)
    : model.ordered.filter((id) => !commanders.has(id) && printed(id)).slice(0, ADD_POOL_SIZE);
  // As `loadServedBuild` reads it: the tournament pool joins only for tournament play from every card.
  if (isTournament(bracket, options.competitive) && !owned && options.powerLimit) {
    const { rate } = options.powerLimit;
    const tournament = [...data.nonland]
      .filter((id) => rate(id) > 0 && !commanders.has(id) && printed(id) && eligibleCandidate(data.cards.get(id), model.mask))
      .sort((a, b) => rate(b) - rate(a) || a - b)
      .slice(0, ADD_POOL_SIZE);
    const existing = new Set(poolIds);
    poolIds.push(...tournament.filter((id) => !existing.has(id)));
  }
  // From a collection the app also serves the open pool, whose lands say how many tapped lands the commander's decks run.
  // Nothing is bought here, so its spells change nothing and stay out.
  const openLands = owned
    ? model.ordered
        .filter((id) => !commanders.has(id) && printed(id))
        .slice(0, ADD_POOL_SIZE)
        .filter((id) => !data.nonland.has(id))
    : [];
  const reachable = new Set([...poolIds, ...commanderIds]);
  const combos = new Map<string, ComboFacts>();
  for (const id of reachable) {
    for (const c of brackets.combosByCard.get(id) ?? []) {
      if (c.pieces.every((p) => reachable.has(p)) && c.commanderPieces.every((p) => commanders.has(p)))
        combos.set(c.variantId, forCommanders(c, commanders));
    }
  }
  const { cards, basics: basicLands } = buildCards(new Set([...reachable, ...openLands]), data);
  // The pair gate and the scorer per mode come from `settings.scoring.build`, as in the app.
  const affinity = options.pairs === false ? null : model.affinityFor(poolIds, 0, () => false);
  const built = buildDeck({
    context: {
      deck: { commanders: commanderIds as CardId[], cards: [] },
      bracket,
      ...(options.competitive ? { competitive: true } : {}),
      bracketSource: 'inferred',
      includeGameChangers: defaultIncludeGameChangers(bracket),
      ownership: owned ? { kind: 'session', catalogEpoch: 'eval', ownedCardIds: [...owned] as CardId[] } : null,
      ...(owned ? { ownershipMode: 'only' as const } : {}),
    },
    poolIds,
    fillIds: openLands,
    includeWinPlan: true,
    cards,
    rates: new Map([...poolIds, ...openLands].map((id) => [id, model.rates(id)])),
    roles: data.roles,
    corpus: model.corpus,
    roleTargets: data.roleTargets,
    roleTags: new Map(),
    scoring: settings.scoring,
    availability: owned ? availability({ owned: new Map([...owned].map((id) => [id, 1])), builtDecks: [] }, new Map()) : null,
    bracketFacts: { rules: brackets.rules, cards: brackets.cards, combos: [...combos.values()] },
    affinity: affinity ? { lifts: affinity.lifts, weights: affinity.weights } : null,
    basics: basicLands,
    staples: data.staples,
    month,
    ...(options.gradeInputs ? { gradeInputs: options.gradeInputs } : {}),
    ...(options.powerLimit ? { powerLimit: options.powerLimit } : {}),
    ...(options.roleFill ? { roleFill: options.roleFill } : {}),
    ...(options.statTargets ? { statTargets: options.statTargets } : {}),
    ...((options.landEntry ?? data.landEntry) ? { landEntry: options.landEntry ?? data.landEntry } : {}),
  });
  const nonbasic = built.groups.flatMap((g) => g.cards.map((c) => c.card.id as number));
  const basics = built.basics.reduce((n, b) => n + b.quantity, 0);
  const picked = built.groups.flatMap((g) => g.cards.filter((c) => c.origin !== 'kept' && data.nonland.has(c.card.id as number)));
  return {
    poolIds,
    estimate: built.estimatedBracket,
    winPlan: built.winPlan,
    basicCards: built.basics.map(({ card, quantity }) => ({ name: card.name, quantity })),
    basicEntries: built.basics.map(({ card, quantity }) => ({ id: card.id as number, quantity })),
    nonbasic: new Set(nonbasic),
    lands: nonbasic.filter((id) => !data.nonland.has(id)).length + basics,
    basics,
    roles: roleCounts(nonbasic, data),
    meanScore: picked.length === 0 ? 0 : mean(picked.map((c) => c.score.total)),
    scores: new Map(picked.map((c) => [c.card.id as number, c.score])),
    open: built.feasibility.open,
  };
}

/**
 * The cards a build reads, as the app's summaries carry them: every reachable card and each basic land, with the mana it
 * makes or finds (`Data.mana`). Build's mana base reads those fields; without them no land, basics included, counts as
 * a source of any colour (T144).
 */
export function buildCards(
  reachable: Iterable<number>,
  data: Pick<Data, 'cards' | 'basics' | 'mana'>,
): { cards: Map<number, RankCard>; basics: Map<BasicColour, RankCard> } {
  const withMana = (card: RankCard): RankCard => {
    const fields = data.mana.get(card.summary.id as number);
    return fields ? { ...card, summary: { ...card.summary, ...fields } } : card;
  };
  const cards = new Map<number, RankCard>();
  for (const id of reachable) {
    const card = data.cards.get(id);
    if (card) cards.set(id, withMana(card));
  }
  const basics = new Map([...data.basics].map(([colour, card]) => [colour, withMana(card)] as const));
  for (const card of basics.values()) cards.set(card.summary.id as number, card);
  return { cards, basics };
}

export function roleCounts(cardIds: readonly number[], data: Data): Map<string, number> {
  const counts = new Map<string, number>();
  for (const id of cardIds) for (const role of data.roles.get(id) ?? []) counts.set(role, (counts.get(role) ?? 0) + 1);
  return counts;
}

export function gradeBuild(built: Built, deck: EvalDeck, data: Data): BuildGrade {
  const deckRoles = roleCounts(deck.cardIds, data);
  const roles = data.roleTargets.map((t) => t.roleId);
  return {
    overlap: deck.cardIds.length === 0 ? 0 : deck.cardIds.filter((id) => built.nonbasic.has(id)).length / deck.cardIds.length,
    landError: Math.abs(built.lands - (deck.cardIds.filter((id) => !data.nonland.has(id)).length + deck.basicLands)),
    basicError: Math.abs(built.basics - deck.basicLands),
    roleError: mean(roles.map((r) => Math.abs((built.roles.get(r) ?? 0) - (deckRoles.get(r) ?? 0)))),
  };
}

/** One damaged deck after Fix's plan (T085). */
export interface RepairGrade {
  /** Deck stats lines out of line: the deck as held out, with the damage, and after the plan. */
  offBefore: number;
  offDamaged: number;
  offAfter: number;
  moves: number;
  /** Share of the removed cards the plan brought back. */
  cameBack: number;
}

/**
 * Deck stats' targets for a commander set as the evaluation knows them: the lands, roles and curve a build aims for.
 * The app blends them toward typical decks and adds card types; the training decks hold neither.
 */
export function repairTargets(model: SetModel, settings: Settings, data: Data, brackets: BracketData): StatTargets {
  const { lands, basics } = landTargets(model.corpus, model.mask, settings.scoring);
  const curve = curveTargetsFor(model.corpus, settings.scoring);
  return {
    source: 'commander',
    label: 'Training decks',
    lands,
    basicLands: basics,
    roles: roleTargetsFor(data.roleTargets, model.corpus, settings.scoring.skeleton.edhrecPrior).map((t) => ({
      roleId: t.roleId,
      label: t.label,
      target: t.target,
    })),
    curve: curve ? Array.from({ length: CURVE_TOP_MANA_VALUE + 1 }, (_, bar) => curve[String(bar)] ?? 0) : [],
    types: [],
    colourSourceCap: settings.scoring.build.colourSourceCaps[maskToIdentity(model.mask).length] ?? null,
    bracketLimits: bracketLimitsOf(brackets.rules, brackets.cards),
  };
}

/**
 * The repair check for one held-out deck (T085): some of its role cards go out for basic lands, Fix plans its moves
 * from the pool the app would read (the adds for the damaged deck, its cards by cut score), and the Deck stats lines
 * are counted before the damage, with it and after the plan. Null for a deck that isn't a full 100, or holds too few
 * role cards to damage.
 */
export function repairDeck(
  deck: EvalDeck,
  model: SetModel,
  settings: Settings,
  data: Data,
  brackets: BracketData,
  /** The EASE context for a v4 row's adds (`Asked.easeFor`, T125 Task 7b); the scorer itself comes with `settings`. */
  easeFor: Asked['easeFor'] = null,
): RepairGrade | null {
  if (deck.commanderIds.length + deck.cardIds.length + deck.basicLands !== COMMANDER_DECK_SIZE) return null;
  if (![...deck.commanderIds, ...deck.cardIds].every((id) => data.cards.has(id))) return null;
  const tracked = new Set(data.roleTargets.map((t) => t.roleId));
  const rolesOf = (id: number) => data.roles.get(id) ?? [];
  const roleCards = deck.cardIds.filter((id) => data.nonland.has(id) && rolesOf(id).some((r) => tracked.has(r)));
  if (roleCards.length < REPAIR_REMOVED_CARDS) return null;
  const removed = new Set(sample(roleCards, REPAIR_REMOVED_CARDS, seededRandom(seedFor(settings.eval.seed, REPAIR_SALT, deck.id))));
  const kept = deck.cardIds.filter((id) => !removed.has(id));

  // Cards as the app's summaries carry them, with the mana they make or find: the colour rows read it.
  const summaryOf = (id: number): CardSummary => ({ ...(data.cards.get(id) as RankCard).summary, ...data.mana.get(id) });
  const tallyCard = (id: number) => toTallyCard(summaryOf(id), rolesOf(id));
  const fixCard = (id: number, score: number): FixCard => ({ card: summaryOf(id), roles: rolesOf(id), score, owned: null });
  /** A deck's basic lands, split by its spells' mana symbols as a build splits them. */
  const basicsFor = (count: number, cardIds: readonly number[]) => {
    const symbols = new Map<string, number>();
    for (const id of [...deck.commanderIds, ...cardIds]) {
      if (isFrontLand(summaryOf(id).typeLine)) continue;
      for (const [colour, n] of manaSymbols(summaryOf(id).manaCost)) symbols.set(colour, (symbols.get(colour) ?? 0) + n);
    }
    return [...splitBasics(count, model.mask, symbols)].flatMap(([colour, quantity]) => {
      const card = data.basics.get(colour);
      return card ? [{ card, quantity }] : [];
    });
  };
  const entriesOf = (cardIds: readonly number[], basics: ReturnType<typeof basicsFor>): TallyEntry[] => [
    ...cardIds.map((id) => ({ card: tallyCard(id), quantity: 1 })),
    ...basics.map((b) => ({ card: tallyCard(b.card.summary.id), quantity: b.quantity })),
  ];
  const commanders = deck.commanderIds.map(tallyCard);
  const damagedBasics = basicsFor(deck.basicLands + removed.size, kept);
  const damaged = buildTally(entriesOf(kept, damagedBasics), commanders);
  const targets = repairTargets(model, settings, data, brackets);
  const bracket: BracketInput = {
    chosen: REPAIR_BRACKET,
    signals: {
      gameChangerCount: 0,
      gameChangerCategoryIds: {},
      massLandDenialIds: [],
      extraTurnIds: [],
      comboBracket: null,
      powerBracket: null,
      competitiveShare: null,
      liftIds: [],
      extraTurnLoop: false,
    },
    combos: [],
    overBracketAdds: new Map(),
  };
  const linesOff = (tally: DeckTally) => {
    const report = gradeStats(tally, targets, bracket);
    return report.total - report.okCount;
  };

  // The pool as the app reads it for Fix: the adds for the damaged deck and the basic lands of its colours to bring in,
  // and every card of the deck to take out, by cut score (a card with no reason to cut fits best).
  const ins: FixCard[] = [
    ...suggestedAdds(deck, kept, model, settings, data, { bracket: REPAIR_BRACKET, month: deck.month, easeFor, repair: true }).map((s) =>
      fixCard(s.card.id, s.score.total),
    ),
    ...[...data.basics.values()]
      .filter((b) => (model.mask === 0 ? b.colorIdentity === 0 : b.colorIdentity !== 0 && (b.colorIdentity & ~model.mask) === 0))
      .map((b) => fixCard(b.summary.id, 0)),
  ];
  const mainIds = [...kept, ...damagedBasics.map((b) => b.card.summary.id as number)];
  const cutCards = new Map<number, RankCard>(damagedBasics.map((b) => [b.card.summary.id as number, b.card]));
  for (const id of [...deck.commanderIds, ...kept]) cutCards.set(id, data.cards.get(id) as RankCard);
  const cuts = rankCuts({
    context: {
      ...contextFor(deck, kept, REPAIR_BRACKET),
      deck: {
        commanders: deck.commanderIds as CardId[],
        cards: [
          ...kept.map((cardId) => ({ cardId: cardId as CardId, quantity: 1, section: 'main' as const })),
          ...damagedBasics.map((b) => ({ cardId: b.card.summary.id, quantity: b.quantity, section: 'main' as const })),
        ],
      },
    },
    cards: cutCards,
    rates: new Map(kept.map((id) => [id, model.rates(id)])),
    roles: new Map(mainIds.map((id) => [id, rolesOf(id)])),
    corpus: model.corpus,
    roleTargets: data.roleTargets,
    scoring: settings.scoring,
    availability: null,
    affinity: settings.scoring.affinity.lowAffinityCuts ? model.affinityFor(kept, 0, () => false) : null,
    limit: mainIds.length,
  });
  const cutScores = new Map(cuts.suggestions.map((s) => [s.card.id as number, s.cutScore]));
  const moves = planFixes({
    tally: damaged,
    targets,
    bracket,
    pool: { ins, deck: mainIds.map((id) => fixCard(id, 1 - (cutScores.get(id) ?? 0))) },
    skipped: [],
    choices: {},
    addedIds: [],
    protectedIds: [],
    illegalIds: [],
  });
  const repaired = buildTally([...damaged.main.values()], commanders);
  for (const move of moves) {
    applyCard(repaired, tallyCard(move.in.id), 1);
    applyCard(repaired, repaired.main.get(move.out.id)?.card ?? tallyCard(move.out.id), -1);
  }
  return {
    offBefore: linesOff(buildTally(entriesOf(deck.cardIds, basicsFor(deck.basicLands, deck.cardIds)), commanders)),
    offDamaged: linesOff(damaged),
    offAfter: linesOff(repaired),
    moves: moves.length,
    cameBack: moves.filter((m) => removed.has(m.in.id)).length / removed.size,
  };
}

/** Per commander key with at least one graded deck: mean add recall, cut precision, collection recall. */
interface CommanderResult {
  bucket: string;
  addRecall: number;
  /** Mean non-staple recall over the decks that hid a card that isn't a staple; null when none did. */
  deepRecall: number | null;
  cutPrecision: number;
  collectionRecall: number;
  decks: number;
  /** The neighbours section: mean recall per ranking (empty when the run leaves it out). */
  arms: Map<string, number>;
}

/** One graded deck's add grades, kept per deck for the slice tables (T116). */
interface DeckGrade {
  addRecall: number;
  deepRecall: number | null;
  bracket: Bracket;
}

/** What a v4 row read in the simulation: under `minDecks` kept decks, the commander's colour identity's model. */
interface SimulatedEase {
  minDecks: number;
  reads: EaseCoverage;
}

interface RunResult {
  easeReport?: ReturnType<typeof easeCoverageCheck>;
  /** Per commander key, from its graded player decks: what the summary and the gate read. */
  commanders: Map<string, CommanderResult>;
  /** Every graded deck by id, TopDeck's included: what the slice tables read. */
  perDeck: Map<string, DeckGrade>;
  /** Player decks graded. */
  decksGraded: number;
  addHits: number;
  stapleHits: number;
  /** Simulated small commanders: mean add recall by training decks kept. */
  simulated: Map<number, number[]>;
  /** The simulation's EASE inputs under a v4 row, apart from `easeReport`: that check is about the graded rankings. */
  simulatedEase?: SimulatedEase;
  edhrecOverlap: number[];
  /** Builds per commander key with a graded deck: mean grades over its held-out decks. */
  builds: Map<string, BuildGrade>;
  /** Share of EDHREC's top cards in the build, per commander with a page. */
  buildEdhrecOverlap: number[];
  /** The repair check's decks (T085), up to REPAIR_DECKS_PER_COMMANDER per graded commander. */
  repairs: RepairGrade[];
  /** The neighbours section: hits and staple hits per ranking over every graded deck. */
  armHits: Map<string, { hits: number; stapleHits: number }>;
  /** Milliseconds per part of the run. */
  ms: Record<string, number>;
}

/** The part of a run that grades one commander in one arm, and the one that simulates it with fewer decks. */
const commanderPart = (arm: ArmName, key: string) => `${arm} ${key}`;
const simulatePart = (arm: ArmName, key: string) => `${arm} simulate ${key}`;

/** The two rankings a run grades, as its saved parts name them: a part of one is never read as the other's. */
type ArmName = 'today' | 'candidate';

/** One commander's grades in one arm: everything the run keeps of it, saved as one part. */
interface CommanderGrades {
  /** Its graded decks for the slice tables, TopDeck's first. */
  perDeck: [id: string, grade: DeckGrade][];
  /** Its graded player decks. */
  results: DeckResult[];
  /** The rest is empty for a commander with no graded player deck. Our pool's top cards, for the EDHREC agreement. */
  oursTop: number[];
  repairs: RepairGrade[];
  builds: BuildGrade[];
  /** The nonbasic cards of its first build, for the EDHREC agreement; null without the builds section. */
  firstBuild: Set<number> | null;
  /** The EASE reads its rankings made, which the coverage check sums over commanders. */
  coverage: EaseCoverage;
}

const addReads = (total: EaseCoverage, reads: EaseCoverage) => {
  for (const kind of Object.keys(total) as (keyof EaseCoverage)[]) total[kind] += reads[kind];
};

/** One commander simulated with fewer decks, saved as one part: mean add recall per deck count, and its EASE reads. */
interface SimulatedGrades {
  recalls: [decksKept: number, recall: number][];
  reads: EaseCoverage;
}

/**
 * Models fitted for the commanders just ahead of the one in hand, `window` of them, so the pool's workers stay busy while
 * one is graded and few models are held at once. `saved` commanders need none. Asked for by place, in order.
 */
function fitsAhead<T>(
  keys: readonly string[],
  window: number,
  saved: (key: string) => boolean,
  start: (key: string) => Promise<T>,
): (place: number) => Promise<T | null> {
  const fitting = new Map<string, Promise<T>>();
  return async (place) => {
    const key = keys[place]!;
    if (saved(key)) return null;
    for (const next of keys.slice(place, place + window)) {
      if (fitting.has(next) || saved(next)) continue;
      const model = start(next);
      // A failed fit is thrown at its commander's turn; one cut short by another commander's error is no error of its own.
      model.catch(() => {});
      fitting.set(next, model);
    }
    const model = fitting.get(key)!;
    fitting.delete(key);
    return model;
  };
}

async function gradeArm(
  arm: ArmName,
  settings: Settings,
  data: Data,
  training: Training,
  trainingDecks: Map<string, EvalDeck[]>,
  heldOut: EvalDeck[],
  brackets: BracketData,
  pool: EasePool | null,
  progress: Progress,
): Promise<RunResult> {
  const e = settings.eval;
  const clock = startClock();
  const heldByKey = groupBy(heldOut, (d) => d.key);
  // Builds are asked for in the newest held-out month: the run's "now".
  const latestMonth = heldOut.reduce((m, d) => (d.month > m ? d.month : m), '');
  // Commander by commander, each model dropped once its decks are graded and built: holding a model per commander at
  // once ran a 212k-deck corpus out of heap (T083). Every deck is still graded with its commander's model, so the
  // results don't change.
  const byCommander = new Map<string, DeckResult[]>();
  const perDeck = new Map<string, DeckGrade>();
  /** Our pool's top cards per graded commander, for the EDHREC agreement below. */
  const oursTop = new Map<string, number[]>();
  // Builds (T063): one per commander and estimated bracket, graded against each held-out deck asking for it.
  const buildGrades = new Map<string, BuildGrade[]>();
  const firstBuild = new Map<string, ReadonlySet<number>>();
  const repairs: RepairGrade[] = [];
  let decksGraded = 0;
  let addHits = 0;
  let stapleHits = 0;
  const ease = settings.deckScoring?.learned?.version === 4 ? settings.deckScoring.learned.ease : null;
  const coverage = newEaseCoverage();
  const easeOptions = ease ? { ...ease, lambdaShare: ease.ridgeShare } : null;
  /** A deck's EASE inputs from its commander's model, near copies of the deck taken out of it. */
  const easeInputs =
    (fitted: EvalEaseModel | null, reads: EaseCoverage) =>
    (deck: EvalDeck): Asked['easeFor'] => {
      if (!ease) return null;
      const copies = fitted ? nearCopies(fitted.copies, deck.cardIds, NEAR_DUPLICATE_JACCARD, fitted.left) : [];
      return (visible, candidates) =>
        evalEaseContext(fitted, visible, candidates, ease.links ?? null, ease.neutralQuantile ?? null, copies, reads);
    };
  const groups = [...heldByKey];
  const keys = groups.map(([key]) => key);
  let fits: ReturnType<typeof fitsAhead<EvalEaseModel | null>> | null = null;
  if (pool && easeOptions) {
    const fit = evalEaseModels(pool, trainingDecks, easeOptions);
    fits = fitsAhead(
      keys,
      pool.size,
      (key) => progress.has(commanderPart(arm, key)),
      (key) => fit(key, heldByKey.get(key)![0]!.identity),
    );
  }
  for (const [index, [key, held]] of groups.entries()) {
    const fitted = fits ? await fits(index) : null;
    const graded = progress.unit(commanderPart(arm, key), (): CommanderGrades => {
      const reads = newEaseCoverage();
      const easeFor = easeInputs(fitted, reads);
      const model = clock.time('models', () => setModel(held[0]?.commanderIds ?? [], training, settings, data));
      // The commander's own pairs are counted on first use: here, so their time shows apart from the rankings'.
      if (training.pairs && training.aggregates.has(key)) clock.time('own pairs', () => training.pairs?.ownFor(key));
      const neighbours = settings.sections.has('neighbours')
        ? clock.time('neighbours', () => neighbourIndex((trainingDecks.get(key) ?? []).map((d) => d.cardIds)))
        : null;
      const grades: CommanderGrades = { perDeck: [], results: [], oursTop: [], repairs: [], builds: [], firstBuild: null, coverage: reads };
      const keepDeck = (deck: EvalDeck, { addRecall, deepRecall, bracket }: DeckResult) =>
        grades.perDeck.push([deck.id, { addRecall, deepRecall, bracket }]);
      // TopDeck decks are graded on adds for their own slice only; every other test, and the gate, read player decks.
      for (const deck of held) {
        if (isPlayerDeck(deck)) continue;
        const result = gradeDeck(deck, model, training, settings, data, brackets, true, clock, null, easeFor(deck));
        if (result) keepDeck(deck, result);
      }
      const decks = held.filter(isPlayerDeck);
      for (const deck of decks) {
        const result = gradeDeck(deck, model, training, settings, data, brackets, false, clock, neighbours, easeFor(deck));
        if (!result) continue;
        keepDeck(deck, result);
        grades.results.push(result);
      }
      if (grades.results.length === 0) return grades;
      grades.oursTop = model.ordered.slice(0, e.edhrecTop);
      if (settings.sections.has('repair')) {
        clock.time('repair', () => {
          for (const deck of decks) {
            if (grades.repairs.length >= REPAIR_DECKS_PER_COMMANDER) break;
            const repair = repairDeck(deck, model, settings, data, brackets, easeFor(deck));
            if (repair) grades.repairs.push(repair);
          }
        });
      }
      if (settings.sections.has('builds')) {
        clock.time('builds', () => {
          const built = new Map<string, Built>();
          for (const deck of decks) {
            const bracket = estimateDeck(deck, data, brackets);
            let b = built.get(String(bracket));
            if (!b) {
              b = buildFor(deck.commanderIds, bracket, model, settings, data, brackets, latestMonth);
              built.set(String(bracket), b);
            }
            grades.firstBuild ??= b.nonbasic;
            grades.builds.push(gradeBuild(b, deck, data));
          }
        });
      }
      return grades;
    });

    for (const [id, grade] of graded.perDeck) perDeck.set(id, grade);
    addReads(coverage, graded.coverage);
    if (graded.results.length === 0) continue;
    decksGraded += graded.results.length;
    for (const result of graded.results) {
      addHits += result.addHits;
      stapleHits += result.stapleHits;
    }
    byCommander.set(key, graded.results);
    oursTop.set(key, graded.oursTop);
    repairs.push(...graded.repairs);
    if (graded.firstBuild) {
      firstBuild.set(key, graded.firstBuild);
      buildGrades.set(key, graded.builds);
    }
  }

  // The colour identities' models, tens of megabytes each, go before the simulation fits its own.
  fits = null;

  const commanders = new Map<string, CommanderResult>();
  const armHits = new Map<string, { hits: number; stapleHits: number }>();
  for (const [key, results] of byCommander) {
    const armRecalls = new Map<string, number[]>();
    for (const r of results) {
      for (const [arm, g] of r.arms ?? []) {
        armRecalls.set(arm, [...(armRecalls.get(arm) ?? []), g.recall]);
        const total = armHits.get(arm) ?? { hits: 0, stapleHits: 0 };
        armHits.set(arm, { hits: total.hits + g.hits, stapleHits: total.stapleHits + g.stapleHits });
      }
    }
    commanders.set(key, {
      bucket: sizeBucket(training.aggregates.get(key)?.decks ?? 0, e.bucketMinDecks),
      addRecall: mean(results.map((r) => r.addRecall)),
      deepRecall: (() => {
        const deep = results.flatMap((r) => (r.deepRecall === null ? [] : [r.deepRecall]));
        return deep.length === 0 ? null : mean(deep);
      })(),
      cutPrecision: mean(results.map((r) => r.cutPrecision)),
      collectionRecall: mean(results.map((r) => r.collectionRecall)),
      decks: results.length,
      arms: new Map([...armRecalls].map(([arm, recalls]) => [arm, mean(recalls)])),
    });
  }

  // Simulated small commanders: some of the same held-out decks (the same ones at every deck count), graded with only a
  // few of the commander's training decks, a v4 row's EASE models included.
  const simulated = new Map<number, number[]>(e.simulatedDecks.map((n) => [n, []]));
  const simulatedReads = newEaseCoverage();
  if (settings.sections.has('simulate')) {
    const from = performance.now();
    const keptDecks = (key: string, n: number) =>
      sample(trainingDecks.get(key) ?? [], n, seededRandom(seedFor(e.seed, SIMULATE_SALT, `${key}:${n}`)));
    const simulatedKeys = keys.filter(
      (key) => (trainingDecks.get(key) ?? []).length >= e.simulateFromDecks && heldByKey.get(key)!.some(isPlayerDeck),
    );
    /** Each commander's models, one per deck count. */
    let thinnedFits: ReturnType<typeof fitsAhead<(EvalEaseModel | null)[]>> | null = null;
    if (pool && easeOptions) {
      const fit = thinnedEaseModels(pool, trainingDecks, easeOptions);
      thinnedFits = fitsAhead(
        simulatedKeys,
        Math.ceil(pool.size / e.simulatedDecks.length),
        (key) => progress.has(simulatePart(arm, key)),
        (key) => Promise.all(e.simulatedDecks.map((n) => fit(key, heldByKey.get(key)![0]!.identity, keptDecks(key, n)))),
      );
    }
    for (const [index, key] of simulatedKeys.entries()) {
      const fitted = thinnedFits ? await thinnedFits(index) : null;
      const { recalls, reads } = progress.unit(simulatePart(arm, key), (): SimulatedGrades => {
        const grades: SimulatedGrades = { recalls: [], reads: newEaseCoverage() };
        const held = heldByKey.get(key)!;
        const graded = sample(
          held.filter(isPlayerDeck),
          SIMULATED_DECKS_PER_COMMANDER,
          seededRandom(seedFor(e.seed, SIMULATE_SALT, `${key}:held`)),
        );
        for (const [i, n] of e.simulatedDecks.entries()) {
          const kept = keptDecks(key, n);
          const aggregates = new Map(training.aggregates);
          if (kept.length === 0) aggregates.delete(key);
          else {
            // Fewer player decks; the key's tournament decks (its cedh group, T139) stay as trained.
            const thinned = aggregate(kept, data, brackets).get(key) as EvalAggregate;
            const full = training.aggregates.get(key);
            if (full) {
              thinned.bands[CEDH_INDEX as 3] = full.bands[CEDH_INDEX as 3];
              thinned.cedhCards = full.cedhCards;
            }
            aggregates.set(key, thinned);
          }
          const reduced = buildTraining(aggregates, data, training);
          if (training.pairs) {
            const keptPairs = pmiOf(keyPairs(kept, (id) => data.facts.get(id)?.releaseMonth ?? null, settings.pairs));
            const all = training.pairs;
            reduced.pairs = { global: all.global, ownFor: (k) => (k === key ? keptPairs : all.ownFor(k)) };
          }
          const model = setModel(held[0]?.commanderIds ?? [], reduced, settings, data);
          const easeFor = easeInputs(fitted?.[i] ?? null, grades.reads);
          const recalls = graded.flatMap((deck) => {
            const r = gradeDeck(deck, model, reduced, settings, data, brackets, true, NO_CLOCK, null, easeFor(deck));
            return r ? [r.addRecall] : [];
          });
          if (recalls.length > 0) grades.recalls.push([n, mean(recalls)]);
        }
        return grades;
      });
      for (const [n, recall] of recalls) simulated.get(n)?.push(recall);
      addReads(simulatedReads, reads);
    }
    clock.ms.simulate = performance.now() - from;
  }

  // EDHREC agreement: our pool's top against EDHREC's top by inclusion, for commanders with a page.
  const edhrecOverlap: number[] = [];
  for (const key of commanders.keys()) {
    const pageRows = data.pages.get(setKeyOf(key.split(':').map(Number)));
    const ourTop = oursTop.get(key);
    if (!pageRows || !ourTop) continue;
    const ours = new Set(ourTop);
    const top = [...pageRows.listings]
      .sort((a, b) => b[1].rate - a[1].rate || a[0] - b[0])
      .slice(0, e.edhrecTop)
      .map(([id]) => id);
    if (top.length > 0) edhrecOverlap.push(top.filter((id) => ours.has(id)).length / top.length);
  }

  const builds = new Map(
    [...buildGrades].map(([key, grades]) => [
      key,
      {
        overlap: mean(grades.map((g) => g.overlap)),
        landError: mean(grades.map((g) => g.landError)),
        basicError: mean(grades.map((g) => g.basicError)),
        roleError: mean(grades.map((g) => g.roleError)),
      },
    ]),
  );
  const buildEdhrecOverlap: number[] = [];
  for (const [key, nonbasic] of firstBuild) {
    const pageRows = data.pages.get(setKeyOf(key.split(':').map(Number)));
    if (!pageRows) continue;
    const top = [...pageRows.listings]
      .sort((x, y) => y[1].rate - x[1].rate || x[0] - y[0])
      .slice(0, e.edhrecTop)
      .map(([id]) => id);
    if (top.length > 0) buildEdhrecOverlap.push(top.filter((id) => nonbasic.has(id)).length / top.length);
  }

  return {
    easeReport: ease ? easeCoverageCheck('Holdout', coverage) : undefined,
    commanders,
    perDeck,
    decksGraded,
    addHits,
    stapleHits,
    simulated,
    ...(ease && settings.sections.has('simulate') ? { simulatedEase: { minDecks: ease.minDecks, reads: simulatedReads } } : {}),
    edhrecOverlap,
    builds,
    buildEdhrecOverlap,
    repairs,
    armHits,
    ms: clock.ms,
  };
}

/** Non-staple recall per commander, for the commanders both runs graded on a card that isn't a staple, in one order. */
async function run(
  arm: ArmName,
  settings: Settings,
  data: Data,
  training: Training,
  trainingDecks: Map<string, EvalDeck[]>,
  heldOut: EvalDeck[],
  brackets: BracketData,
  progress: Progress,
): Promise<RunResult> {
  const pool = settings.deckScoring?.learned?.version === 4 ? new EasePool() : null;
  try {
    return await gradeArm(arm, settings, data, training, trainingDecks, heldOut, brackets, pool, progress);
  } finally {
    await pool?.close();
  }
}

function deepPairs(baseline: RunResult, candidate: RunResult, keys: readonly string[]) {
  const pairs = keys.flatMap((k) => {
    const b = baseline.commanders.get(k)?.deepRecall;
    const c = candidate.commanders.get(k)?.deepRecall;
    return b === null || b === undefined || c === null || c === undefined ? [] : [{ b, c }];
  });
  return { baselineDeepRecall: pairs.map((p) => p.b), candidateDeepRecall: pairs.map((p) => p.c) };
}

export function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = out.get(key);
    if (group) group.push(item);
    else out.set(key, [item]);
  }
  return out;
}

/** The sections a run grades besides adds: `--only`'s when given, every one with `--full`, else the quick ones. */
function sectionsFor(full: boolean, only: readonly string[] | undefined): Set<EvalSection> {
  if (!only) return new Set(full ? OPTIONAL_SECTIONS : QUICK_SECTIONS);
  const known = (name: string): name is EvalSection => (OPTIONAL_SECTIONS as readonly string[]).includes(name);
  const unknown = only.filter((name) => name !== ALWAYS_SECTION && !known(name));
  if (unknown.length > 0) throw new Error(`--only takes ${[ALWAYS_SECTION, ...OPTIONAL_SECTIONS].join(', ')}; got ${unknown.join(', ')}.`);
  return new Set(only.filter(known));
}

/** Deep merge of plain objects; arrays and values in `over` replace. */
function merge<T>(base: T, over: unknown): T {
  if (over === null || typeof over !== 'object' || Array.isArray(over) || base === null || typeof base !== 'object')
    return (over ?? base) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) out[k] = merge(out[k], v);
  return out as T;
}

interface Summary {
  label: string;
  commanders: number;
  decksGraded: number;
  addRecall: Interval;
  /** Recall over the hidden cards that aren't staples, over the commanders that hid one. */
  deepRecall: Interval;
  cutPrecision: Interval;
  collectionRecall: Interval;
  stapleRate: number;
  buckets: { bucket: string; commanders: number; addRecall: Interval }[];
  simulated: { decksKept: number; commanders: number; addRecall: number }[];
  /** Under a v4 row only. */
  simulatedEase?: SimulatedEase;
  edhrecOverlap: { commanders: number; mean: number };
  build: { commanders: number; overlap: Interval; landError: number; basicError: number; roleError: number; edhrecOverlap: number };
  /** The repair check (T085): shares of its decks, and means over them. */
  repair: {
    decks: number;
    inLine: number;
    restored: number;
    offBefore: number;
    offDamaged: number;
    offAfter: number;
    moves: number;
    cameBack: number;
  };
  /**
   * The neighbours section, one row per ranking (today's first): mean recall, its difference from today's per commander
   * (a paired interval), the Sol Ring rate, and mean recall per size bucket.
   */
  neighbours: { arm: string; addRecall: Interval; vsToday: Interval; stapleRate: number; buckets: Record<string, number> }[];
  /** The sections the run graded besides adds: the numbers of the others are empty, not zero. */
  sections: EvalSection[];
  /** Milliseconds per part of the run. */
  ms: Record<string, number>;
}

function summarize(label: string, result: RunResult, order: readonly string[], e: EvalConfig, sections: ReadonlySet<EvalSection>): Summary {
  const rows = order.flatMap((k) => (result.commanders.has(k) ? [result.commanders.get(k)!] : []));
  const buckets = [...groupBy(rows, (r) => r.bucket)].map(([bucket, rs]) => ({
    bucket,
    commanders: rs.length,
    addRecall: bootstrapMean(
      rs.map((r) => r.addRecall),
      e.bootstrapResamples,
      e.seed,
    ),
  }));
  return {
    label,
    commanders: rows.length,
    decksGraded: result.decksGraded,
    addRecall: bootstrapMean(
      rows.map((r) => r.addRecall),
      e.bootstrapResamples,
      e.seed,
    ),
    deepRecall: bootstrapMean(
      rows.flatMap((r) => (r.deepRecall === null ? [] : [r.deepRecall])),
      e.bootstrapResamples,
      e.seed,
    ),
    cutPrecision: bootstrapMean(
      rows.map((r) => r.cutPrecision),
      e.bootstrapResamples,
      e.seed,
    ),
    collectionRecall: bootstrapMean(
      rows.map((r) => r.collectionRecall),
      e.bootstrapResamples,
      e.seed,
    ),
    stapleRate: result.addHits === 0 ? 0 : result.stapleHits / result.addHits,
    buckets: buckets.sort((a, b) => a.bucket.localeCompare(b.bucket)),
    simulated: [...result.simulated].map(([decksKept, recalls]) => ({ decksKept, commanders: recalls.length, addRecall: mean(recalls) })),
    ...(result.simulatedEase ? { simulatedEase: result.simulatedEase } : {}),
    edhrecOverlap: { commanders: result.edhrecOverlap.length, mean: mean(result.edhrecOverlap) },
    build: summarizeBuilds(result, order, e),
    repair: {
      decks: result.repairs.length,
      inLine: mean(result.repairs.map((r) => (r.offAfter === 0 ? 1 : 0))),
      restored: mean(result.repairs.map((r) => (r.offAfter <= r.offBefore ? 1 : 0))),
      offBefore: mean(result.repairs.map((r) => r.offBefore)),
      offDamaged: mean(result.repairs.map((r) => r.offDamaged)),
      offAfter: mean(result.repairs.map((r) => r.offAfter)),
      moves: mean(result.repairs.map((r) => r.moves)),
      cameBack: mean(result.repairs.map((r) => r.cameBack)),
    },
    neighbours: summarizeNeighbours(result, rows, e),
    sections: OPTIONAL_SECTIONS.filter((section) => sections.has(section)),
    ms: result.ms,
  };
}

function summarizeNeighbours(result: RunResult, rows: readonly CommanderResult[], e: EvalConfig): Summary['neighbours'] {
  const graded = rows.filter((r) => r.arms.has(TODAY_ARM));
  const arms = [...(graded[0]?.arms.keys() ?? [])];
  return arms.map((arm) => {
    const recallOf = (r: CommanderResult) => r.arms.get(arm) ?? 0;
    const hits = result.armHits.get(arm) ?? { hits: 0, stapleHits: 0 };
    return {
      arm,
      addRecall: bootstrapMean(graded.map(recallOf), e.bootstrapResamples, e.seed),
      vsToday: bootstrapMean(
        graded.map((r) => recallOf(r) - (r.arms.get(TODAY_ARM) ?? 0)),
        e.bootstrapResamples,
        e.seed,
      ),
      stapleRate: hits.hits === 0 ? 0 : hits.stapleHits / hits.hits,
      buckets: Object.fromEntries(
        [...groupBy(graded, (r) => r.bucket)]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([bucket, rs]) => [bucket, mean(rs.map(recallOf))]),
      ),
    };
  });
}

function summarizeBuilds(result: RunResult, order: readonly string[], e: EvalConfig): Summary['build'] {
  const grades = order.flatMap((k) => (result.builds.has(k) ? [result.builds.get(k)!] : []));
  return {
    commanders: grades.length,
    overlap: bootstrapMean(
      grades.map((g) => g.overlap),
      e.bootstrapResamples,
      e.seed,
    ),
    landError: mean(grades.map((g) => g.landError)),
    basicError: mean(grades.map((g) => g.basicError)),
    roleError: mean(grades.map((g) => g.roleError)),
    edhrecOverlap: mean(result.buildEdhrecOverlap),
  };
}

export const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const interval = (i: Interval) => `${pct(i.mean)} (${pct(i.low)}–${pct(i.high)})`;
/** A difference in percentage points with its interval: "+1.2 (0.4 to 2.0)". */
const signedPoints = (i: Interval) =>
  `${i.mean >= 0 ? '+' : ''}${(i.mean * 100).toFixed(1)} (${(i.low * 100).toFixed(1)} to ${(i.high * 100).toFixed(1)})`;

function markdown(summaries: readonly Summary[], extras: string[]): string {
  const lines = ['# Offline evaluation', '', ...extras, ''];
  for (const s of summaries) {
    lines.push(
      `## ${s.label}`,
      '',
      `${s.commanders} commanders, ${s.decksGraded} held-out player decks graded (TopDeck's are in the slice tables).`,
      '',
    );
    lines.push('| Test | Mean (95% interval) |', '|---|---|');
    const ran = (section: EvalSection) => s.sections.includes(section);
    lines.push(`| Adds recall@k | ${interval(s.addRecall)} |`);
    lines.push(`| Non-staple recall@k (hidden cards that aren't staples) | ${interval(s.deepRecall)} |`);
    if (ran('cuts')) lines.push(`| Cuts precision@k | ${interval(s.cutPrecision)} |`);
    if (ran('collection')) lines.push(`| Collection-mode recall@k | ${interval(s.collectionRecall)} |`);
    lines.push(`| Sol Ring rate (hits that are staples) | ${pct(s.stapleRate)} |`, '');
    lines.push('| Size bucket | Commanders | Adds recall@k |', '|---|---|---|');
    for (const b of s.buckets) lines.push(`| ${b.bucket} | ${b.commanders} | ${interval(b.addRecall)} |`);
    if (ran('simulate')) {
      lines.push(
        '',
        `| Simulated: training decks kept (up to ${SIMULATED_DECKS_PER_COMMANDER} held-out decks per commander) | Commanders | Adds recall@k |`,
        '|---|---|---|',
      );
      for (const sim of s.simulated) lines.push(`| ${sim.decksKept} | ${sim.commanders} | ${pct(sim.addRecall)} |`);
      lines.push(
        '',
        'The decks a simulated commander drops still count in the colour baseline, the band counts over every commander and the global pairs, for every scorer, which slightly flatters small commanders.',
      );
      if (s.simulatedEase) {
        const { minDecks, reads } = s.simulatedEase;
        lines.push(
          '',
          `Simulated EASE: a commander's model is fitted on the decks it keeps, and under ${minDecks} of them it reads its colour ` +
            `identity's, fitted without the decks it dropped. Candidate reads: own ${reads.own}, colour ${reads.colour}, none ` +
            `${reads.none}, neutral ${reads.neutral}, apart from the EASE coverage check, which is about the graded rankings.`,
        );
      }
    }
    if (ran('neighbours') && s.neighbours.length > 0) {
      const bucketNames = Object.keys(s.neighbours[0]?.buckets ?? {});
      lines.push(
        '',
        `Neighbours (report only): the commander's N training decks most like the visible cards (cosine) vote, each by its ` +
          `similarity; today's list follows once the vote runs out. "Copies kept" leaves in training decks within Jaccard ` +
          `${NEAR_DUPLICATE_JACCARD} of the held-out deck, which the other rows skip. "Blend" fuses today's list and the vote by ` +
          `reciprocal rank (k ${RRF_K}).`,
        '',
        `| Ranking | Adds recall@k | vs today, points (95% interval) | Sol Ring rate | ${bucketNames.join(' | ')} |`,
        `|---|---|---|---|${bucketNames.map(() => '---|').join('')}`,
      );
      for (const n of s.neighbours) {
        lines.push(
          `| ${n.arm} | ${interval(n.addRecall)} | ${n.arm === TODAY_ARM ? '' : signedPoints(n.vsToday)} | ${pct(n.stapleRate)} | ${bucketNames.map((b) => pct(n.buckets[b] ?? 0)).join(' | ')} |`,
        );
      }
    }
    lines.push(
      '',
      `EDHREC agreement: ${pct(s.edhrecOverlap.mean)} of EDHREC's top cards in our pool's top, over ${s.edhrecOverlap.commanders} commanders with a page.`,
      '',
    );
    const b = s.build;
    if (ran('builds')) {
      lines.push(
        `Builds (${b.commanders} commanders, every card available): ${interval(b.overlap)} of a held-out deck's cards in the build; ` +
          `off by ${b.landError.toFixed(1)} lands, ${b.basicError.toFixed(1)} basic lands and ${b.roleError.toFixed(1)} cards per role on average; ` +
          `${pct(b.edhrecOverlap)} of EDHREC's top cards in the build.`,
        '',
      );
    }
    const r = s.repair;
    if (ran('repair')) {
      lines.push(
        `Repair (${r.decks} decks, ${REPAIR_REMOVED_CARDS} role cards each swapped for basic lands, then Fix's plan): ` +
          `${pct(r.inLine)} end with every Deck stats line in line and ${pct(r.restored)} with no more lines off than before the damage; ` +
          `lines off ${r.offBefore.toFixed(1)} before, ${r.offDamaged.toFixed(1)} damaged, ${r.offAfter.toFixed(1)} after; ` +
          `${r.moves.toFixed(1)} moves on average; ${pct(r.cameBack)} of the removed cards came back.`,
        '',
      );
    }
    const skipped = OPTIONAL_SECTIONS.filter((section) => !ran(section));
    if (skipped.length > 0) lines.push(`Not run: ${skipped.join(', ')} (\`--full\` runs every section, \`--only\` picks them).`, '');
    lines.push(`Time: ${timings(s.ms) || 'none, every part was saved'}.`, '');
  }
  return lines.join('\n');
}

/** Declared brackets from this one up are the yardstick row of the band table: authors who call their deck 4 or 5. */
const DECLARED_HIGH_BRACKET = 4;
/** The band table's rows, lowest first, as `bandOf` splits our estimate. */
const BAND_LABELS: Record<CountedBand, string> = {
  low: 'low (brackets 1–2)',
  mid: 'middle (bracket 3)',
  high: 'high (brackets 4–5): the bracket-4/5 lift',
};

/** One slice's row: today's mean, and with a candidate its mean and the paired lift. */
interface SliceRow {
  slice: string;
  today: SliceMean;
  candidate: SliceMean | null;
  lift: SliceLift | null;
}

/** The slice tables (T116), reported beside the gate and never read by it. */
interface Slices {
  topdeck: { recall: SliceRow; deepRecall: SliceRow; commanders: { today: number; candidate: number | null } };
  bands: SliceRow[];
}

const scoresOf = (result: RunResult, pick: (g: DeckGrade) => number | null): DeckScores =>
  new Map([...result.perDeck].map(([id, g]) => [id, pick(g)]));

function sliceRow(slice: string, ids: readonly string[], baseline: DeckScores, candidate: DeckScores | null, e: EvalConfig): SliceRow {
  return {
    slice,
    today: sliceMean(baseline, ids, e.bootstrapResamples, e.seed),
    candidate: candidate ? sliceMean(candidate, ids, e.bootstrapResamples, e.seed) : null,
    lift: candidate ? pairedSliceLift(baseline, candidate, ids, e.bootstrapResamples, e.seed) : null,
  };
}

/**
 * The TopDeck slice (its held-out decks, graded on adds) and the player decks split by our bracket band, estimated from
 * the visible cards as the deck asks for it (the same in both arms), plus a yardstick row of decks declared 4–5.
 */
function sliceTables(heldOut: readonly EvalDeck[], data: Data, baseline: RunResult, candidate: RunResult | null, e: EvalConfig): Slices {
  const recall = (r: RunResult) => scoresOf(r, (g) => g.addRecall);
  const deep = (r: RunResult) => scoresOf(r, (g) => g.deepRecall);
  const topdeckIds = heldOut.filter((d) => !isPlayerDeck(d)).map((d) => d.id);
  const keyOf = new Map(heldOut.map((d) => [d.id, d.key]));
  const commandersIn = (r: RunResult) => new Set(topdeckIds.filter((id) => r.perDeck.has(id)).map((id) => keyOf.get(id))).size;

  const players = heldOut.filter(isPlayerDeck).map((d) => d.id);
  const byBand = groupBy(
    players.filter((id) => baseline.perDeck.has(id)),
    (id) => bandOf(baseline.perDeck.get(id)?.bracket ?? 0),
  );
  const declaredHigh = players.filter((id) => (data.declaredBrackets.get(id) ?? 0) >= DECLARED_HIGH_BRACKET);
  const baseRecall = recall(baseline);
  const candRecall = candidate ? recall(candidate) : null;
  return {
    topdeck: {
      recall: sliceRow('Adds recall@k', topdeckIds, baseRecall, candRecall, e),
      deepRecall: sliceRow('Non-staple recall@k', topdeckIds, deep(baseline), candidate ? deep(candidate) : null, e),
      commanders: { today: commandersIn(baseline), candidate: candidate ? commandersIn(candidate) : null },
    },
    bands: [
      ...COUNTED_BANDS.map((band) => sliceRow(BAND_LABELS[band], byBand.get(band) ?? [], baseRecall, candRecall, e)),
      sliceRow(`declared ${DECLARED_HIGH_BRACKET}+ (the authors' own, a yardstick only)`, declaredHigh, baseRecall, candRecall, e),
    ],
  };
}

function sliceMarkdown(s: Slices): string[] {
  const withCandidate = s.topdeck.recall.lift !== null;
  const t = s.topdeck;
  const lines = [
    '## Slices (reported beside the gate, never gated)',
    '',
    'Means over decks with 95% bootstrap intervals; decks are resampled one by one, so where many share a commander the ' +
      "interval is narrower than the gate's per-commander one. Lifts pair each deck with itself across the arms.",
    '',
    `TopDeck slice: held-out TopDeck decks, graded on adds only. Commanders graded: today's settings ${t.commanders.today}` +
      (t.commanders.candidate !== null ? `, candidate ${t.commanders.candidate}.` : '.'),
    '',
  ];
  if (t.recall.today.decks === 0) lines.push('No held-out TopDeck deck was graded.', '');
  else {
    lines.push(
      `| Test | Decks | Today's settings |${withCandidate ? ' Candidate | Lift, points (95% interval) |' : ''}`,
      `|---|---|---|${withCandidate ? '---|---|' : ''}`,
    );
    for (const row of [t.recall, t.deepRecall]) lines.push(sliceLine(row));
    lines.push('');
  }
  lines.push(
    "Player decks by our bracket band, estimated from the cards the deck shows (the bracket it asks for). The declared row reads authors' brackets: a yardstick, never a score or a check.",
    '',
    `| Band | Decks | Today's settings |${withCandidate ? ' Candidate | Lift, points (95% interval) |' : ''}`,
    `|---|---|---|${withCandidate ? '---|---|' : ''}`,
    ...s.bands.map(sliceLine),
    '',
  );
  return lines;
}

/** A slice row: with a candidate, both arms' paired means and the lift; without, today's mean and interval. */
function sliceLine(row: SliceRow): string {
  if (!row.lift || !row.candidate) return `| ${row.slice} | ${row.today.decks} | ${interval(row.today.mean)} |`;
  return `| ${row.slice} | ${row.lift.decks} | ${pct(row.lift.baseline)} | ${pct(row.lift.candidate)} | ${signedPoints(row.lift.lift)} |`;
}

/** One arm's training: the play rates and pairs from the decks its settings count. */
interface Arm {
  training: Training;
  trainingDecks: Map<string, EvalDeck[]>;
  decks: number;
  /** Its training decks per source, for the report. */
  bySource: string;
}

/** The sources a config leaves out, as one comparable string. */
const sourcesKey = (config: CorpusConfig) => [...uncountedSources(config)].sort().join(',');

/** Which add ranker scoring settings use, for the report. */
const rankerOf = (scoring: ScoringConfig) =>
  scoring.learned ? `learned v${scoring.learned.version} (${scoring.learned.fittedOn})` : 'weights.add (no learned ranker)';

/** A candidate file's content: the settings it sets, by part. */
interface Overrides {
  scoring?: unknown;
  corpus?: unknown;
}

/**
 * A candidate file (`{ "scoring": {...}, "corpus": {...} }`) merged over today's settings. Its corpus part reaches the
 * corpus config too, so `"countTopdeckDecks": true` makes the candidate train on TopDeck's decks.
 */
function candidateSettingsOf(file: string, overrides: Overrides, base: Settings): Settings {
  const corpus = merge(base.config, overrides.corpus);
  const switchValue = (corpus as Partial<CorpusConfig>).countTopdeckDecks;
  if (typeof switchValue !== 'boolean') throw new Error(`${file}: corpus.countTopdeckDecks must be true or false.`);
  const settings = parseCorpusSettings(corpus);
  const scoring = parseScoringConfig(merge(base.scoring, overrides.scoring));
  return {
    ...base,
    corpus: settings,
    config: { ...base.config, ...settings, countTopdeckDecks: switchValue },
    ...(scoring.learned?.version === 4
      ? { deckScoring: scoring, scoring: { ...scoring, learned: base.scoring.learned ?? null } }
      : { scoring }),
  };
}

export async function evalHoldout({
  candidatePath,
  noHarm = false,
  timeSplit = false,
  snapshotMonth,
  full = false,
  only,
  snapshotIn,
  command,
  startOver = false,
}: {
  candidatePath?: string;
  /** Grade the candidate on the no-harm bar (recall holds) instead of the default one (recall rises). */
  noHarm?: boolean;
  timeSplit?: boolean;
  snapshotMonth?: string;
  full?: boolean;
  only?: readonly string[];
  /** Read decks, cards and settings from an `eval:ranker` snapshot instead of the database. */
  snapshotIn?: string;
  /**
   * With `snapshotIn`: the command as typed, without `--start-over`. The run then saves each finished part, and the same
   * command continues a stopped one (`lib/eval-progress.ts`). Unset, nothing is saved.
   */
  command?: readonly string[];
  /** With `command`: works every part out again, whatever a stopped run saved. */
  startOver?: boolean;
} = {}): Promise<void> {
  const sections = sectionsFor(full, only);
  if (startOver && !snapshotIn) throw new Error('eval:holdout --start-over goes with --from: only a run on a snapshot saves its progress.');
  if (!snapshotIn)
    console.log(
      'progress: nothing is saved, so a stop loses this run: it reads the live database, which can change before it is continued. ' +
        'To continue after a stop, take a snapshot (`eval:ranker --snapshot file`) and run on it with --from.',
    );
  // What decides a run's result beside its command: hashed before any of it is read, so a later edit never passes for it.
  const inputs: Record<string, string> =
    command && snapshotIn
      ? {
          'the evaluation code': codeHash(),
          Node: process.version,
          // As read, whatever `command` says of them.
          'the options': JSON.stringify({ full, only, timeSplit, snapshotMonth, noHarm }),
          ...inputHashes([
            ['--from', snapshotIn],
            ['--candidate', candidatePath],
          ]),
        }
      : {};
  // Read straight after its hash, not after the load: an edit in between would be graded under the hash of the file before it.
  const overrides = candidatePath ? (JSON.parse(readFileSync(candidatePath, 'utf8')) as Overrides) : null;
  const setup = startClock();
  const sql = snapshotIn ? null : connect();
  const started = Date.now();
  try {
    const loadFrom = performance.now();
    const source = snapshotIn
      ? await fromSnapshot(snapshotIn, sections.has('builds') || sections.has('repair'))
      : await fromDatabase(sql as Sql);
    const { config, scoringValue, pairsValue, pairPoolDepth, data } = source;
    setup.ms.load = performance.now() - loadFrom;
    const baseSettings: Settings = {
      pairs: parsePairSettings(pairsValue),
      corpus: config,
      config,
      scoring: parseScoringConfig(scoringValue),
      eval: parseEvalConfig(scoringValue?.eval),
      pairPoolDepth,
      sections,
    };
    const e = baseSettings.eval;
    // The holdout has no card grade inputs (T131): a mode switched to the grade builds here with its fallback scorer.
    const grade = baseSettings.scoring.build.grade;
    if (sections.has('builds') && (grade?.collection || grade?.allCards))
      console.warn("eval:holdout: Build's grade switch is on, and the holdout can't read the grade: builds use each mode's scorer.");
    if (snapshotIn) console.log(`eval:holdout: from the snapshot ${snapshotIn} (${source.takenAt}).`);
    // The time split holds out every deck updated after the EDHREC snapshot; otherwise a seeded share. The snapshot's
    // month is pinned with --snapshot-month: the live one moves with every EDHREC fetch, and after a fetch this month
    // nothing is newer, so recorded runs couldn't be repeated.
    if (snapshotMonth !== undefined && !/^\d{4}-\d{2}$/.test(snapshotMonth)) throw new Error('--snapshot-month takes YYYY-MM.');
    const snapshot = snapshotMonth ?? data.edhrecMonth;
    if (timeSplit && !snapshot) throw new Error('--time-split needs an EDHREC snapshot (corpus.edhrec_commanders is empty).');
    const split = timeSplit ? `time split: decks updated after ${snapshot}` : `seeded ${e.holdoutShare * 100}% split (seed ${e.seed})`;
    console.log(`eval:holdout: ${split}; sections: ${[ALWAYS_SECTION, ...sections].join(', ')}`);
    const heldBy = (d: EvalDeck) => (timeSplit ? d.month > (snapshot ?? '') : isHeldOut(d.id, e.seed, e.holdoutShare));
    // A cross-posted deck's copies share a side, so an arm that counts another source never trains on a graded deck.
    const splitDeck = splitDeckOf(data.decks);
    const held = (d: EvalDeck) => heldBy(splitDeck(d));
    // Graded: held-out decks from every source, a cross-posted one once, so both arms grade the same decks.
    const heldOut = acrossSources(data.decks, () => true).filter(held);
    const trainable = data.decks.filter((d) => !held(d));

    // The candidate is checked first, so a malformed file stops the run before the long part.
    const candidateSettings = candidatePath ? candidateSettingsOf(candidatePath, overrides as Overrides, baseSettings) : null;
    const unread = unreadCandidateKeys(overrides, sections);
    if (unread) {
      // Stops before the training, the long part: both passes would rank every graded deck the same.
      console.log(
        `eval:holdout: nothing to grade. The candidate sets only Build's ${unread.map((k) => `\`${k}\``).join(', ')}, which no ` +
          `section of this run reads (sections: ${[ALWAYS_SECTION, ...sections].join(', ')}), so it ranks every held-out deck as ` +
          "today's settings do. This is not a pass. Build's own test is `eval:ranker --rebuild`; `--only builds` grades its builds here.",
      );
      process.exitCode = EXIT_NOT_GRADED;
      return;
    }
    if (source.localMana) inputs["the local database's mana fields"] = source.localMana;
    const progress = command && snapshotIn ? openProgress({ command, inputs, startOver }) : NO_PROGRESS;
    // Brackets first: the training counts each deck in its bracket's band, as the precompute does.
    const brackets = anchoredBrackets(source.brackets, trainable);
    // Each arm trains on the sources its settings count; an arm that counts the same ones shares the training.
    const trainFor = (settings: Settings): Arm => {
      const train = countedDecks(trainable, settings.config);
      const training = setup.time('training', () => buildTraining(aggregate(train, data, brackets, topdeckDecks(trainable)), data));
      const trainingDecks = groupBy(train, (d) => d.key);
      training.pairs = setup.time('corpus pairs', () => trainingPairs(train, trainingDecks, data, settings.pairs));
      return { training, trainingDecks, decks: train.length, bySource: decksBySource(train) };
    };
    let arm: Arm | null = trainFor(baseSettings);
    console.log(`eval:holdout: ${data.decks.length} decks, ${arm.decks} training (${arm.bySource}), ${heldOut.length} held out.`);

    const baseline = await run('today', baseSettings, data, arm.training, arm.trainingDecks, heldOut, brackets, progress);
    const order = [...baseline.commanders.keys()].sort();
    const summaries = [summarize("Today's settings", baseline, order, e, sections)];
    const extras: string[] = [
      `Run ${new Date().toISOString()}: seed ${e.seed}, ${timeSplit ? `every deck updated after the EDHREC snapshot (${snapshot}) held out` : `${pct(e.holdoutShare)} held out`}, ${e.hiddenCards} cards hidden, recall@${e.recallAt}, ` +
        `${e.injectedCuts} planted, precision@${e.cutPrecisionAt}, ${e.bootstrapResamples} resamples.` +
        resumedNote(progress),
    ];
    if (baseline.easeReport) extras.push(baseline.easeReport.detail);
    const rankers = [`today's settings ${rankerOf(baseSettings.scoring)}`];
    const trainingLines = [`today's settings ${arm.decks.toLocaleString('en-US')} (${arm.bySource})`];

    // Authors' declared brackets against our estimate: a check on the estimator only, never a score. Declared 1 and 5
    // can't match: the estimate stays within 2–4. Player decks only: a TopDeck deck's bracket is 5 by source, not
    // estimated from its cards.
    const agreement = new Map<string, number>();
    let declaredDecks = 0;
    let exact = 0;
    for (const deck of heldOut) {
      if (deck.source === TOPDECK_SOURCE) continue;
      const declared = data.declaredBrackets.get(deck.id);
      if (declared === undefined) continue;
      const estimated = estimateDeck(deck, data, brackets);
      declaredDecks += 1;
      if (estimated === Math.min(4, Math.max(2, declared))) exact += 1;
      const cell = `${declared}→${estimated}`;
      agreement.set(cell, (agreement.get(cell) ?? 0) + 1);
    }
    extras.push(
      agreement.size === 0
        ? 'Bracket estimator: no held-out player deck has a declared bracket yet (the crawl records them from T056 on).'
        : `Bracket estimator: ${pct(exact / declaredDecks)} of ${declaredDecks} player decks' declared brackets matched (1 and 5 read as 2 and 4); ` +
            `declared→estimated: ${[...agreement]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([cell, n]) => `${cell} ${n}`)
              .join(', ')}.`,
    );

    let gateLines: string[] = [];
    let candidate: RunResult | null = null;
    if (candidateSettings) {
      if (sourcesKey(candidateSettings.config) !== sourcesKey(baseSettings.config)) {
        // Released before the candidate's is built: two trainings over the whole corpus don't fit in memory at once.
        arm = null;
        arm = trainFor(candidateSettings);
        console.log(`eval:holdout: the candidate counts other sources: ${arm.decks} training (${arm.bySource}).`);
      }
      trainingLines.push(`candidate ${arm.decks.toLocaleString('en-US')} (${arm.bySource})`);
      rankers.push(`candidate ${rankerOf(candidateSettings.deckScoring ?? candidateSettings.scoring)}`);
      const graded = await run('candidate', candidateSettings, data, arm.training, arm.trainingDecks, heldOut, brackets, progress);
      // A commander keeps the baseline's size bucket: an arm that counts more sources can move it up one, and the bucket
      // check must compare the same commanders.
      for (const [key, c] of graded.commanders) c.bucket = baseline.commanders.get(key)?.bucket ?? c.bucket;
      candidate = graded;
      if (graded.easeReport) extras.push(graded.easeReport.detail);
      const candidateSummary = summarize('Candidate', graded, order, e, sections);
      summaries.push(candidateSummary);
      // Player decks only: `commanders` holds no TopDeck deck, which the slice tables report apart.
      const keys = order.filter((k) => graded.commanders.has(k));
      const gate = withEaseCoverage(
        evaluateGate({
          baselineRecall: keys.map((k) => baseline.commanders.get(k)?.addRecall ?? 0),
          candidateRecall: keys.map((k) => graded.commanders.get(k)?.addRecall ?? 0),
          buckets: summaries[0]!.buckets.map((b) => ({
            bucket: b.bucket,
            baseline: b.addRecall,
            candidateMean: candidateSummary.buckets.find((c) => c.bucket === b.bucket)?.addRecall.mean ?? 0,
          })),
          ...deepPairs(baseline, graded, keys),
          resamples: e.bootstrapResamples,
          seed: e.seed,
          minCommanders: e.minCommanders,
          bar: noHarm ? 'no-harm' : 'rise',
        }),
        baseline.easeReport,
        graded.easeReport,
      );
      gateLines = [
        `## Gate (held-out player decks, ${split}; the regression fixtures are the fourth check, run separately): ${gate.pass ? 'PASS' : 'FAIL'} (${noHarm ? 'no-harm bar: recall holds' : 'rise bar: recall rises'})`,
        '',
        ...gate.checks.map((c) => `- ${c.pass ? 'pass' : 'FAIL'}: ${c.name}: ${c.detail}`),
        '- not run here: the regression fixtures (`yarn workspace @mtg/web regress`); the gate passes only with them',
        '',
      ];
      if (!gate.pass) process.exitCode = 1;
    }

    extras.push(
      `Training decks by source: ${trainingLines.join('; ')}.`,
      `Add ranker: ${rankers.join('; ')}.`,
      `Setup time: ${timings(setup.ms)}.`,
    );
    const slices = sliceTables(heldOut, data, baseline, candidate, e);
    const report =
      markdown(summaries, extras) + `\n${sliceMarkdown(slices).join('\n')}` + (gateLines.length > 0 ? `\n${gateLines.join('\n')}` : '');
    const dir = path.join(DATA_DIR, 'reports');
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    writeFileSync(path.join(dir, `eval-${stamp}.md`), report);
    writeFileSync(path.join(dir, `eval-${stamp}.json`), JSON.stringify({ summaries, slices, extras, gate: gateLines }, null, 2));
    progress.finish();
    if (baseline.easeReport?.pass === false) process.exitCode = 1;
    console.log(report);
    console.log(`eval:holdout: report in ${dir} (${Math.round((Date.now() - started) / MS_PER_SECOND)} s).`);
  } finally {
    await sql?.end({ timeout: 5 });
  }
}

/** What a run reads: the corpus settings, the scoring and pair rows, the pool depth, the decks and cards, the bracket data. */
interface Source {
  config: CorpusConfig;
  scoringValue: Record<string, unknown> | undefined;
  pairsValue: unknown;
  pairPoolDepth: number;
  data: Data;
  brackets: BracketData;
  takenAt: string;
  /** The mana fields a snapshot lacked and the local database gave, as a hash: an input beside the snapshot's own. */
  localMana?: string;
}

/** Everything from one moment, so a sync or a collation during the read can't grade new decks on old pages. */
export const fromDatabase = (pool: Sql): Promise<Source> => fromOneMoment(pool, readSource);

async function readSource(sql: Sql): Promise<Source> {
  const config = await loadCorpusConfig(sql);
  const [rows, [pairsRow], pairPoolDepth] = await Promise.all([
    loadScoringRows(sql),
    sql<{ value: unknown }[]>`select value from public.app_config where key = 'pairs'`,
    loadPairPoolDepth(sql),
  ]);
  const brackets = await loadBracketData(sql);
  const data = await loadData(sql, config);
  return {
    config,
    // What the app serves: the learned row folded in, when there is one.
    scoringValue: withLearned(rows.scoring, rows.learnedRanker, rows.buildRanker),
    pairsValue: pairsRow?.value,
    pairPoolDepth,
    data,
    brackets,
    takenAt: new Date().toISOString(),
  };
}

async function fromSnapshot(file: string, builds: boolean): Promise<Source> {
  const s = readSnapshot(file);
  // A snapshot from before the field has none at all.
  s.data.mana ??= new Map();
  let localMana: string | undefined;
  // Builds and the repair check read the mana each card makes (`buildCards`, T144): a snapshot taken without it reads
  // it from the local database, whose card ids a local snapshot shares. Other sections never need it.
  if (builds && s.data.mana.size === 0) {
    if (s.remote) throw new Error('eval:holdout: this hosted snapshot has no mana fields, which builds need. Take a new one.');
    const sql = connect();
    try {
      const fields = [...(await loadManaFields(sql))].sort(([a], [b]) => a - b);
      s.data.mana = new Map(fields);
      localMana = createHash('sha256').update(JSON.stringify(fields)).digest('hex');
    } finally {
      await sql.end();
    }
    console.log(`eval:holdout: the snapshot had no mana fields; read ${s.data.mana.size} cards' from the local database.`);
  }
  // Builds read which lands enter tapped (T144), from the snapshot's Tagger tags.
  s.data.landEntry ??= landEntryOf(s.data, s.content.cardTags, s.content.tagIds);
  return {
    config: s.config,
    scoringValue: withLearned(s.scoring, s.learnedRanker, s.buildRanker),
    pairsValue: s.pairs,
    pairPoolDepth: s.pairPoolDepth,
    data: s.data,
    brackets: s.brackets,
    takenAt: s.takenAt,
    ...(localMana ? { localMana } : {}),
  };
}

/**
 * The bracket data with each combo reached once, through its least-played piece, rather than once per piece. Every
 * lookup still checks all of a combo's pieces, so the combos a deck holds are the same.
 */
export function anchoredBrackets(input: BracketData, base: readonly EvalDeck[]): BracketData {
  // Every query here checks *all* pieces against a set (including buildFor's
  // reachable pool). Visit each variant once via its least-played piece.
  // Build still constructs its own full per-piece index for incremental picks.
  const frequency = new Map<number, number>();
  for (const d of base) for (const id of d.cardIds) frequency.set(id, (frequency.get(id) ?? 0) + 1);
  const anchors = new Map<number, NonNullable<ReturnType<BracketData['combosByCard']['get']>>>();
  for (const [id, variants] of input.combosByCard) {
    const anchored = variants.filter((c) => c.pieces.reduce((a, b) => ((frequency.get(a) ?? 0) <= (frequency.get(b) ?? 0) ? a : b)) === id);
    if (anchored.length) anchors.set(id, anchored);
  }
  return { ...input, combosByCard: anchors };
}
