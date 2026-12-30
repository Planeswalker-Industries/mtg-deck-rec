import {
  addPoolScore,
  cardPrior,
  commanderShare,
  countsFromTotals,
  identityBaselineDecks,
  isDerivedPair,
  pageEvidence,
  pickCorpusSources,
  scaledPrior,
  servedCardRates,
  servedCorpusScore,
  sourceDeckTotals,
  type BaselineCounts,
  type CardFacts,
  type CorpusSources,
  type RowSums,
  type CorpusScoring,
  type CorpusSettings,
  type SourceDeckTotals,
} from '@mtg/core/scoring';
import { BRACKET_BANDS } from '@mtg/core/commander';
import { loadRoleCards } from '../lib/corpus';
import { connect, fromOneMoment, reserve, type ReservedSql, type Sql } from '../lib/db';
import {
  canonicalJson,
  copyRows,
  edhrecProfiles,
  eligibleAt,
  loadBaselines,
  loadCardFacts,
  loadCardShapes,
  loadEdhrecHeaders,
  loadEdhrecPages,
  loadIdentityMonths,
  loadKeyRows,
  loadKeys,
  loadPairPoolDepth,
  loadPoolCards,
  loadScoringConfig,
  loadServingSettings,
  NO_BAND_COUNT,
  type CardShape,
  type EdhrecHeaders,
  type KeyRow,
  type KeyRows,
  type PageRows,
} from '../lib/serving';
import { finishRun, heartbeat, startRun, SYNC_RUN_STALE_AFTER, type SyncMetrics } from '../lib/sync-runs';

/** Commanders whose rows are merged per transaction: small enough that a merge holds its locks briefly. */
const SETS_PER_CHUNK = 200;
/** Scores moving less than this aren't rewritten, as aggregate:corpus treats shrunk inclusion and synergy. */
const SCORE_TOLERANCE = 0.001;
/** Counts are sums of 1s and partner weights: a difference this small is float noise, not a changed count. */
const COUNT_TOLERANCE = 1e-9;
/** A full run that would leave fewer rows than this share of the last full run's refuses, as the aggregate does. */
const MIN_ROW_SHARE = 0.8;
/** Full runs one baseline may start: the first, and two more for one that failed, was cut off or met a deploy. */
const MAX_FULL_TRIES = 3;
/** Where the stats come from, as sync_runs records it. */
const SCORES_URI = 'postgres:public.commander_card_stats';

/** What a full run's record holds from its start. */
const FULL_RUN: SyncMetrics = { full: 1 };

/** A commander or pair the serving tables score. */
interface CommanderSet {
  commander1: number;
  /** 0 for a single commander. */
  commander2: number;
}

/** The last field is band_decks_with as a Postgres array literal, or null while a source's row has no bands. */
type ScoreRow = [number, number, number, number, number, number, number | null, number | null, number | null, number | null, string | null];

const SCORE_COLUMNS = [
  'commander_1',
  'commander_2',
  'card_id',
  'decks_with',
  'commander_decks',
  'pool_score',
  'corpus_value',
  'weight_scale',
  'prior_rate',
  'prior_decks',
  'band_decks_with',
];
/** A card no source deck ran: no deck of any band. */
const NO_BAND_DECKS = `{${BRACKET_BANDS.map(() => 0).join(',')}}`;
const SET_COLUMNS = [
  'commander_1',
  'commander_2',
  'use_commander',
  'has_sources',
  'derived',
  'edhrec_floor',
  'edhrec_decks',
  'edhrec_role_profile',
  'edhrec_curve_profile',
];
const POOL_COLUMNS = ['commander_1', 'commander_2', 'card_id', 'pool_score'];
const PRIOR_COLUMNS = ['commander_1', 'commander_2', 'card_id', 'prior_rate', 'prior_decks'];

/**
 * Every commander (or pair) the serving tables score: each key, each commander of a pair on its own, and, with the
 * EDHREC prior on, every single commander with a page (most commanders we hold no decks for). A pair with a page but no
 * key stays a pair no key knows, combined from its partners' totals per request without the prior: scoring it here
 * would store every card its partners' decks borrow (3,200 such pairs locally, 6.5M rows).
 */
function commanderSets(keys: readonly KeyRow[], only: ReadonlySet<number> | null, pageKeys: Iterable<string>): CommanderSet[] {
  const sets = new Map<string, CommanderSet>();
  const add = (commander1: number, commander2: number) => {
    if (only && !only.has(commander1) && !only.has(commander2)) return;
    sets.set(`${commander1}:${commander2}`, { commander1, commander2 });
  };
  for (const k of keys) {
    add(k.commander1, k.commander2 ?? 0);
    if (k.commander2 !== null) {
      add(k.commander1, 0);
      add(k.commander2, 0);
    }
  }
  for (const key of pageKeys) {
    const [c1, c2] = key.split(':').map(Number);
    if (c1 !== undefined && c2 === 0) add(c1, 0);
  }
  return [...sets.values()].sort((a, b) => a.commander1 - b.commander1 || a.commander2 - b.commander2);
}

/**
 * Commanders that get partner_card_totals: those in a pair, and those who can take a partner, since a pair no key knows
 * is combined from its two partners' totals.
 */
function partnerCommanders(keys: readonly KeyRow[], only: ReadonlySet<number> | null): number[] {
  const ids = new Set<number>();
  for (const k of keys) {
    if (k.commander2 !== null) {
      ids.add(k.commander1);
      ids.add(k.commander2);
    } else if (k.partners) ids.add(k.commander1);
  }
  return [...ids].filter((id) => !only || only.has(id)).sort((a, b) => a - b);
}

/** A card the add pool may hold (live, legal, not a basic land), with what the pool orders and filters it by. */
interface PoolCard {
  name: string;
  identity: number;
}

interface Inputs {
  settings: CorpusSettings;
  /** app_config.precompute.pairPoolDepth: how much of a derived pair's pool is stored (0: no pair is derived). */
  pairPoolDepth: number;
  /** The cards a pool may hold, by id. */
  poolCards: Map<number, PoolCard>;
  /** EDHREC's role and curve profiles by page (T062), as JSON text for the stage. */
  profiles: Map<string, { roles: string; curve: string }>;
  /** EDHREC pages by commander set, when the prior is on (empty otherwise). */
  pages: Map<string, PageRows>;
  /** app_config.scoring's corpus score shape. */
  scoring: CorpusScoring;
  keysByCommander: Map<number, KeyRow[]>;
  rowsByKey: Map<number, KeyRows>;
  baselines: Map<number, BaselineCounts>;
  facts: Map<number, CardFacts>;
  identityMonths: Map<number, Record<string, number>>;
}

const UNKNOWN_CARD: CardFacts = { identity: 0, releaseMonth: null };

/** The keys whose decks count for a commander set, as the request picks them (pickCorpusSources). */
function pickSet(set: CommanderSet, inputs: Inputs): CorpusSources {
  const ids = set.commander2 === 0 ? [set.commander1] : [set.commander1, set.commander2];
  const involved = [...new Set(ids.flatMap((id) => inputs.keysByCommander.get(id) ?? []))].sort((a, b) => a.id - b.id);
  return pickCorpusSources(ids, involved, inputs.settings);
}

const pageOf = (set: CommanderSet, inputs: Inputs) => inputs.pages.get(`${set.commander1}:${set.commander2}`) ?? null;

/**
 * A keyed pair that borrows its partners' other decks (under minDecks of its own) is derived (T070): a request works its
 * counts out from the pair's own stats and its partners' totals, so only its pool order and EDHREC listings are stored.
 */
const isDerived = (set: CommanderSet, picked: CorpusSources, inputs: Inputs) =>
  isDerivedPair(set.commander2 === 0 ? 1 : 2, picked, inputs.pairPoolDepth);

/**
 * Which pool a commander set's requests draw on (commander_sets): adds use its own cards once its evidence (its decks,
 * plus its EDHREC page's capped strength) earns a share of the score; the rater and pages whenever anything counts.
 * The page's floor and size go with it, for the cards it has no row for.
 */
const setFlags = (set: CommanderSet, picked: CorpusSources, inputs: Inputs) => {
  const page = pageOf(set, inputs);
  const evidence = picked.effectiveDeckCount + pageEvidence(page?.page ?? null, inputs.settings);
  return [
    set.commander1,
    set.commander2,
    commanderShare(evidence, inputs.settings) > 0,
    picked.sources.length > 0 || pageEvidence(page?.page ?? null, inputs.settings) > 0,
    isDerived(set, picked, inputs),
    page ? page.page.floor : null,
    page ? page.page.deckCount : null,
    inputs.profiles.get(`${set.commander1}:${set.commander2}`)?.roles ?? null,
    inputs.profiles.get(`${set.commander1}:${set.commander2}`)?.curve ?? null,
  ] as const;
};

/** One commander's (or pair's) rows: every card a source deck ran, scored as the request would score it. */
function* scoreRows(set: CommanderSet, picked: CorpusSources, inputs: Inputs): Generator<ScoreRow> {
  const page = pageOf(set, inputs);
  if (picked.sources.length === 0 && !page) return;
  const pooled = picked.borrowedDeckCount > 0;

  const sums = new Map<number, RowSums>();
  // Band counts summed at the sources' weights, like decks_with; null once any source's row for the card has none.
  const bandSums = new Map<number, number[] | null>();
  for (const source of picked.sources) {
    const rows = inputs.rowsByKey.get(source.id);
    if (!rows) continue;
    for (let i = 0; i < rows.cardIds.length; i++) {
      const cardId = rows.cardIds[i] ?? 0;
      let sum = sums.get(cardId);
      if (!sum) {
        sum = { decksWith: 0, tooEarly: 0 };
        sums.set(cardId, sum);
      }
      // keyRowSums, inlined: a million and a half rows per full run.
      sum.decksWith += source.weight * (rows.decksWith[i] ?? 0);
      sum.tooEarly += source.weight * (source.deckCount - (eligibleAt(rows, i) ?? source.deckCount));
      const at = i * BRACKET_BANDS.length;
      const bandSum = bandSums.get(cardId);
      if (rows.bands[at] === NO_BAND_COUNT) bandSums.set(cardId, null);
      else if (bandSum === undefined)
        bandSums.set(
          cardId,
          BRACKET_BANDS.map((_, b) => source.weight * (rows.bands[at + b] ?? 0)),
        );
      else if (bandSum !== null)
        for (let b = 0; b < bandSum.length; b++) bandSum[b] = (bandSum[b] ?? 0) + source.weight * (rows.bands[at + b] ?? 0);
    }
  }

  // Cards the page lists get a row even when no deck of ours ran them: the prior speaks for them.
  if (page) for (const cardId of page.listings.keys()) if (!sums.has(cardId)) sums.set(cardId, { decksWith: 0, tooEarly: 0 });

  // The sources' deck totals depend only on a card's identity and release month.
  const totalsMemo = new Map<string, SourceDeckTotals>();
  for (const [cardId, sum] of sums) {
    const facts = inputs.facts.get(cardId) ?? UNKNOWN_CARD;
    const memoKey = `${facts.identity}:${facts.releaseMonth ?? ''}`;
    let totals = totalsMemo.get(memoKey);
    if (!totals) {
      totals = sourceDeckTotals(picked.sources, facts);
      totalsMemo.set(memoKey, totals);
    }
    const counts = countsFromTotals(totals, sum);
    const baseline = inputs.baselines.get(cardId) ?? {
      rate: 0,
      decksWith: 0,
      eligibleDecks: identityBaselineDecks(inputs.identityMonths, facts),
    };
    const listing = page?.listings.get(cardId) ?? null;
    const prior = cardPrior(page?.page ?? null, listing, baseline.rate, inputs.settings);
    const score = servedCorpusScore(servedCardRates(counts, baseline, inputs.settings, pooled, prior), inputs.settings, inputs.scoring);
    // The pool order reads the baseline as float4 cast to float8, as the retired rec_add_candidates did; fround gives
    // that exact value, so ties fall the same way.
    const poolScore = addPoolScore(counts, Math.fround(baseline.rate), inputs.settings.shrinkAlpha, inputs.scoring, prior);
    yield [
      set.commander1,
      set.commander2,
      cardId,
      counts.decksWith,
      counts.commanderDecks,
      poolScore,
      score?.value ?? null,
      score?.weightScale ?? null,
      listing ? Math.fround(listing.rate) : null,
      listing ? listing.potentialDecks : null,
      bandsLiteral(bandSums.get(cardId)),
    ];
  }
}

/** A card's summed band counts as a Postgres array literal for COPY: absent means no source deck ran it. */
const bandsLiteral = (bands: readonly number[] | null | undefined): string | null =>
  bands === undefined ? NO_BAND_DECKS : bands === null ? null : `{${bands.join(',')}}`;

type PoolRow = [number, number, number, number];
type PriorRow = [number, number, number, number, number];

/**
 * A derived pair's stored rows: the first `pairPoolDepth` cards by the pool's order among those a pool may hold in the
 * pair's colours, and every card its EDHREC page lists.
 */
function derivedRows(set: CommanderSet, picked: CorpusSources, inputs: Inputs): { pool: PoolRow[]; priors: PriorRow[] } {
  const identity = picked.own?.identity ?? 0;
  const candidates: { cardId: number; poolScore: number; name: string }[] = [];
  const priors: PriorRow[] = [];
  for (const [c1, c2, cardId, , , poolScore, , , priorRate, priorDecks] of scoreRows(set, picked, inputs)) {
    if (priorRate !== null && priorDecks !== null) priors.push([c1, c2, cardId, priorRate, priorDecks]);
    const card = inputs.poolCards.get(cardId);
    if (card && (card.identity & ~identity) === 0) candidates.push({ cardId, poolScore, name: card.name });
  }
  // serving_commander_pool's order: pool score, then name.
  candidates.sort((a, b) => b.poolScore - a.poolScore || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    pool: candidates.slice(0, inputs.pairPoolDepth).map((c): PoolRow => [set.commander1, set.commander2, c.cardId, c.poolScore]),
    priors,
  };
}

/** How many rows a commander set will have: the cards its sources ran. */
function setSize(set: CommanderSet, inputs: Inputs): number {
  const picked = pickSet(set, inputs);
  const page = pageOf(set, inputs);
  if (picked.sources.length === 1 && !page) return inputs.rowsByKey.get(picked.sources[0]?.id ?? 0)?.cardIds.length ?? 0;
  const cards = new Set<number>(page?.listings.keys() ?? []);
  for (const s of picked.sources) for (const id of inputs.rowsByKey.get(s.id)?.cardIds ?? []) cards.add(id);
  return cards.size;
}

/**
 * Stages one chunk of commander sets and merges it: rows that moved are rewritten, rows that went are removed, and each
 * set's commander_sets flags are written where they changed.
 */
async function mergeChunk(
  db: ReservedSql,
  chunk: readonly CommanderSet[],
  inputs: Inputs,
): Promise<{ staged: number; written: number; removed: number; derived: number; poolRows: number; priorRows: number }> {
  await db`truncate stg_scores, stg_sets, stg_pool, stg_priors`;
  const picked = chunk.map((set) => {
    const p = pickSet(set, inputs);
    return { set, picked: p, derived: isDerived(set, p, inputs) };
  });
  await copyRows(
    db,
    'stg_sets',
    SET_COLUMNS,
    picked.map(({ set, picked: p }) => setFlags(set, p, inputs)),
  );
  // A derived pair stages its pool and listings instead of score rows (T070).
  const pool: PoolRow[] = [];
  const priors: PriorRow[] = [];
  const staged = await copyRows(
    db,
    'stg_scores',
    SCORE_COLUMNS,
    (function* () {
      for (const { set, picked: p, derived } of picked) {
        if (!derived) {
          yield* scoreRows(set, p, inputs);
          continue;
        }
        const rows = derivedRows(set, p, inputs);
        pool.push(...rows.pool);
        priors.push(...rows.priors);
      }
    })(),
  );
  await copyRows(db, 'stg_pool', POOL_COLUMNS, pool);
  await copyRows(db, 'stg_priors', PRIOR_COLUMNS, priors);
  await db`begin`;
  try {
    await db`
      insert into public.commander_sets as s
        (commander_1, commander_2, use_commander, has_sources, derived, edhrec_floor, edhrec_decks, edhrec_role_profile, edhrec_curve_profile)
      select commander_1, commander_2, use_commander, has_sources, derived, edhrec_floor, edhrec_decks,
             edhrec_role_profile::jsonb, edhrec_curve_profile::jsonb
      from stg_sets
      on conflict (commander_1, commander_2) do update set
        use_commander = excluded.use_commander,
        has_sources = excluded.has_sources,
        derived = excluded.derived,
        edhrec_floor = excluded.edhrec_floor,
        edhrec_decks = excluded.edhrec_decks,
        edhrec_role_profile = excluded.edhrec_role_profile,
        edhrec_curve_profile = excluded.edhrec_curve_profile
      where (s.use_commander, s.has_sources, s.derived, s.edhrec_floor, s.edhrec_decks, s.edhrec_role_profile, s.edhrec_curve_profile)
        is distinct from (excluded.use_commander, excluded.has_sources, excluded.derived, excluded.edhrec_floor, excluded.edhrec_decks,
                          excluded.edhrec_role_profile, excluded.edhrec_curve_profile)
    `;
    const [removed] = await db<{ n: number }[]>`
      with gone as (
        delete from public.commander_card_scores s
        using stg_sets t
        where s.commander_1 = t.commander_1 and s.commander_2 = t.commander_2
          and not exists (
            select 1 from stg_scores n
            where n.commander_1 = s.commander_1 and n.commander_2 = s.commander_2 and n.card_id = s.card_id
          )
        returning 1
      )
      select count(*)::int as n from gone
    `;
    // An update of the rows that moved, then an insert of the new ones: `insert … on conflict do update … where` locks
    // and logs every conflicting row even when nothing changes, which on a full pass is every row in the table.
    const [updated] = await db<{ n: number }[]>`
      with changed as (
        update public.commander_card_scores s set
          decks_with = n.decks_with,
          commander_decks = n.commander_decks,
          pool_score = n.pool_score,
          corpus_value = n.corpus_value,
          weight_scale = n.weight_scale,
          prior_rate = n.prior_rate,
          prior_decks = n.prior_decks,
          band_decks_with = n.band_decks_with
        from stg_scores n
        where s.commander_1 = n.commander_1 and s.commander_2 = n.commander_2 and s.card_id = n.card_id
          and ((s.prior_rate, s.prior_decks) is distinct from (n.prior_rate, n.prior_decks)
            or abs(s.decks_with - n.decks_with) > ${COUNT_TOLERANCE}
            or abs(s.commander_decks - n.commander_decks) > ${COUNT_TOLERANCE}
            or abs(s.pool_score - n.pool_score) >= ${SCORE_TOLERANCE}
            or (s.corpus_value is null) <> (n.corpus_value is null)
            or abs(s.corpus_value - n.corpus_value) >= ${SCORE_TOLERANCE}
            or (s.weight_scale is null) <> (n.weight_scale is null)
            or abs(s.weight_scale - n.weight_scale) >= ${SCORE_TOLERANCE}
            -- Both sides are real[], so an unchanged sum rounds the same way; null on both sides compares as no change.
            -- A row written before the cedh group (T139) has three entries and is written once with four.
            or (s.band_decks_with is null) <> (n.band_decks_with is null)
            or cardinality(s.band_decks_with) <> cardinality(n.band_decks_with)
            or abs(s.band_decks_with[1] - n.band_decks_with[1]) > ${COUNT_TOLERANCE}
            or abs(s.band_decks_with[2] - n.band_decks_with[2]) > ${COUNT_TOLERANCE}
            or abs(s.band_decks_with[3] - n.band_decks_with[3]) > ${COUNT_TOLERANCE}
            or abs(s.band_decks_with[4] - n.band_decks_with[4]) > ${COUNT_TOLERANCE})
        returning 1
      )
      select count(*)::int as n from changed
    `;
    const [inserted] = await db<{ n: number }[]>`
      with added as (
        insert into public.commander_card_scores
          (commander_1, commander_2, card_id, decks_with, commander_decks, pool_score, corpus_value, weight_scale, prior_rate, prior_decks,
           band_decks_with)
        select commander_1, commander_2, card_id, decks_with, commander_decks, pool_score, corpus_value, weight_scale, prior_rate, prior_decks,
               band_decks_with
        from stg_scores
        on conflict (commander_1, commander_2, card_id) do nothing
        returning 1
      )
      select count(*)::int as n from added
    `;
    const derived = await mergeDerived(db);
    await db`commit`;
    return {
      staged,
      written: (updated?.n ?? 0) + (inserted?.n ?? 0) + derived.written,
      removed: (removed?.n ?? 0) + derived.removed,
      derived: picked.filter((p) => p.derived).length,
      poolRows: pool.length,
      priorRows: priors.length,
    };
  } catch (err) {
    await db`rollback`.catch(() => {});
    throw err;
  }
}

/**
 * The chunk's derived pairs into commander_pair_pool and commander_card_priors, inside mergeChunk's transaction: rows of
 * the chunk's sets that went are removed (a pair no longer derived loses them all), moved rows rewritten, new ones
 * inserted.
 */
async function mergeDerived(db: ReservedSql): Promise<{ written: number; removed: number }> {
  const [gonePool] = await db<{ n: number }[]>`
    with gone as (
      delete from public.commander_pair_pool s
      using stg_sets t
      where s.commander_1 = t.commander_1 and s.commander_2 = t.commander_2
        and not exists (
          select 1 from stg_pool n where n.commander_1 = s.commander_1 and n.commander_2 = s.commander_2 and n.card_id = s.card_id
        )
      returning 1
    )
    select count(*)::int as n from gone
  `;
  const [gonePriors] = await db<{ n: number }[]>`
    with gone as (
      delete from public.commander_card_priors s
      using stg_sets t
      where s.commander_1 = t.commander_1 and s.commander_2 = t.commander_2
        and not exists (
          select 1 from stg_priors n where n.commander_1 = s.commander_1 and n.commander_2 = s.commander_2 and n.card_id = s.card_id
        )
      returning 1
    )
    select count(*)::int as n from gone
  `;
  // Update what moved, then insert what is new, as for the scores.
  const [updatedPool] = await db<{ n: number }[]>`
    with changed as (
      update public.commander_pair_pool s set pool_score = n.pool_score
      from stg_pool n
      where s.commander_1 = n.commander_1 and s.commander_2 = n.commander_2 and s.card_id = n.card_id
        and abs(s.pool_score - n.pool_score) >= ${SCORE_TOLERANCE}
      returning 1
    )
    select count(*)::int as n from changed
  `;
  const [insertedPool] = await db<{ n: number }[]>`
    with added as (
      insert into public.commander_pair_pool (commander_1, commander_2, card_id, pool_score)
      select commander_1, commander_2, card_id, pool_score from stg_pool
      on conflict (commander_1, commander_2, card_id) do nothing
      returning 1
    )
    select count(*)::int as n from added
  `;
  const [updatedPriors] = await db<{ n: number }[]>`
    with changed as (
      update public.commander_card_priors s set prior_rate = n.prior_rate, prior_decks = n.prior_decks
      from stg_priors n
      where s.commander_1 = n.commander_1 and s.commander_2 = n.commander_2 and s.card_id = n.card_id
        and (s.prior_rate, s.prior_decks) is distinct from (n.prior_rate, n.prior_decks)
      returning 1
    )
    select count(*)::int as n from changed
  `;
  const [insertedPriors] = await db<{ n: number }[]>`
    with added as (
      insert into public.commander_card_priors (commander_1, commander_2, card_id, prior_rate, prior_decks)
      select commander_1, commander_2, card_id, prior_rate, prior_decks from stg_priors
      on conflict (commander_1, commander_2, card_id) do nothing
      returning 1
    )
    select count(*)::int as n from added
  `;
  return {
    written: (updatedPool?.n ?? 0) + (insertedPool?.n ?? 0) + (updatedPriors?.n ?? 0) + (insertedPriors?.n ?? 0),
    removed: (gonePool?.n ?? 0) + (gonePriors?.n ?? 0),
  };
}

/** partner_card_totals for these commanders: every key each leads or shares, at full weight. */
async function mergePartnerTotals(
  db: ReservedSql,
  commanders: readonly number[],
  inputs: Inputs,
  full: boolean,
): Promise<{ staged: number; written: number; removed: number }> {
  await db`create temp table if not exists stg_totals (commander_id integer not null, card_id integer not null, decks_with integer not null, too_early integer not null)`;
  await db`create temp table if not exists stg_commanders (commander_id integer primary key)`;
  await db`truncate stg_totals, stg_commanders`;
  await copyRows(
    db,
    'stg_commanders',
    ['commander_id'],
    commanders.map((id) => [id]),
  );
  const staged = await copyRows(
    db,
    'stg_totals',
    ['commander_id', 'card_id', 'decks_with', 'too_early'],
    (function* () {
      for (const commander of commanders) {
        const totals = new Map<number, RowSums>();
        for (const key of inputs.keysByCommander.get(commander) ?? []) {
          const rows = inputs.rowsByKey.get(key.id);
          if (!rows) continue;
          for (let i = 0; i < rows.cardIds.length; i++) {
            const cardId = rows.cardIds[i] ?? 0;
            const t = totals.get(cardId) ?? { decksWith: 0, tooEarly: 0 };
            t.decksWith += rows.decksWith[i] ?? 0;
            t.tooEarly += key.deckCount - (eligibleAt(rows, i) ?? key.deckCount);
            totals.set(cardId, t);
          }
        }
        for (const [cardId, t] of totals) yield [commander, cardId, t.decksWith, t.tooEarly];
      }
    })(),
  );
  await db`begin`;
  try {
    const [removed] = await db<{ n: number }[]>`
      with gone as (
        delete from public.partner_card_totals p
        where ${full ? db`true` : db`p.commander_id in (select commander_id from stg_commanders)`}
          and not exists (select 1 from stg_totals n where n.commander_id = p.commander_id and n.card_id = p.card_id)
        returning 1
      )
      select count(*)::int as n from gone
    `;
    // Update what moved, then insert what is new: an upsert would lock and log every unchanged row too.
    const [updated] = await db<{ n: number }[]>`
      with changed as (
        update public.partner_card_totals p set decks_with = n.decks_with, too_early = n.too_early
        from stg_totals n
        where n.commander_id = p.commander_id and n.card_id = p.card_id
          and (p.decks_with, p.too_early) is distinct from (n.decks_with, n.too_early)
        returning 1
      )
      select count(*)::int as n from changed
    `;
    const [inserted] = await db<{ n: number }[]>`
      with added as (
        insert into public.partner_card_totals (commander_id, card_id, decks_with, too_early)
        select commander_id, card_id, decks_with, too_early from stg_totals
        on conflict (commander_id, card_id) do nothing
        returning 1
      )
      select count(*)::int as n from added
    `;
    await db`commit`;
    return { staged, written: (updated?.n ?? 0) + (inserted?.n ?? 0), removed: removed?.n ?? 0 };
  } catch (err) {
    await db`rollback`.catch(() => {});
    throw err;
  }
}

/**
 * Removes the rows of every set not in `stg_sets`, and returns how many. commander_sets names each set with rows, since a
 * chunk writes both in one transaction: looking there spares reading all of commander_card_scores for the few that
 * dropped out (6 min of a full run on hosted, 2026-12-29). Its own rows go last, so a cut-off removal is found again.
 */
async function removeDroppedSets(db: ReservedSql): Promise<number> {
  await db`drop table if exists stg_dropped`;
  await db`
    create temp table stg_dropped as
    select s.commander_1, s.commander_2 from public.commander_sets s
    where not exists (select 1 from stg_sets t where t.commander_1 = s.commander_1 and t.commander_2 = s.commander_2)
  `;
  // Without its size the planner may read the whole table for a few sets.
  await db`analyze stg_dropped`;
  let removed = 0;
  for (const table of ['commander_card_scores', 'commander_pair_pool', 'commander_card_priors']) {
    const { count } = await db`
      delete from public.${db(table)} s using stg_dropped d where s.commander_1 = d.commander_1 and s.commander_2 = d.commander_2
    `;
    removed += count;
  }
  await db`delete from public.commander_sets s using stg_dropped d where s.commander_1 = d.commander_1 and s.commander_2 = d.commander_2`;
  return removed;
}

export interface ScoresResult {
  status: 'succeeded' | 'failed_sanity';
  rows: number;
}

/**
 * commander_card_scores and partner_card_totals from the per-key stats (T055). With `commanderIds`, only the commanders
 * and pairs involving them (the per-commander pass after their decks changed); without, every one, and rows of
 * commanders that no longer have decks go. Rows are written only where they moved. `onProgress` is called whenever a part
 * is done, so the worker can tell a long run from a stuck one.
 */
export async function precomputeScores({
  commanderIds,
  force = false,
  sql: given,
  onProgress = () => {},
}: { commanderIds?: readonly number[]; force?: boolean; sql?: Sql; onProgress?: () => void } = {}): Promise<ScoresResult> {
  const sql = given ?? connect();
  const full = commanderIds === undefined;
  const only = full ? null : new Set(commanderIds);
  let runId: number | null = null;
  try {
    const [version] = await sql<{ at: Date | null }[]>`select max(computed_at) as at from public.commander_stats`;
    const start = await startRun(
      sql,
      'precompute_scores',
      { uri: SCORES_URI, updatedAt: (version?.at ?? new Date(0)).toISOString() },
      true,
    );
    if (start.kind === 'skipped') return { status: 'succeeded', rows: 0 };
    runId = start.runId;
    // Said at the start, so a run that never ends still counts as a try (`fullScoresDue`).
    if (full) await sql`update public.sync_runs set metrics = ${sql.json(FULL_RUN)} where id = ${runId}`;

    // Every input from one moment, on one connection: a sync or a collation that commits meanwhile is the next pass's.
    const read = await fromOneMoment(sql, async (db) => {
      const [settings, scoringConfig, keys, baselines, facts, identityMonths, pairPoolDepth, poolCards] = await Promise.all([
        loadServingSettings(db),
        loadScoringConfig(db),
        loadKeys(db),
        loadBaselines(db),
        loadCardFacts(db),
        loadIdentityMonths(db),
        loadPairPoolDepth(db),
        loadPoolCards(db),
      ]);
      const keysByCommander = new Map<number, KeyRow[]>();
      for (const k of keys) {
        for (const id of k.commander2 === null ? [k.commander1] : [k.commander1, k.commander2]) {
          keysByCommander.set(id, [...(keysByCommander.get(id) ?? []), k]);
        }
      }
      // The prior off (cap 0) means no page counts: the scores are our decks' alone, as before T061.
      const priorOn = settings.edhrecPriorCap > 0;
      const edhrec = priorOn ? await loadEdhrecHeaders(db) : { fetchRunId: null, headers: new Map() satisfies EdhrecHeaders };
      const sets = commanderSets(keys, only, edhrec.headers.keys());
      const partners = partnerCommanders(keys, only);
      // Only the keys these commanders' sets can draw on, when the run is for a few commanders.
      const neededKeys = full
        ? undefined
        : [
            ...new Set(
              [...sets.flatMap((s) => [s.commander1, s.commander2]), ...partners].flatMap((id) =>
                (keysByCommander.get(id) ?? []).map((k) => k.id),
              ),
            ),
          ];
      // And only their own pages: a set reads no page but its own.
      const pages = await loadEdhrecPages(db, edhrec.headers, full ? undefined : sets.map((s) => `${s.commander1}:${s.commander2}`));
      // EDHREC's role and curve profiles for every page that counts (T062).
      const [rolesByCard, shapes] = priorOn
        ? await Promise.all([loadRoleCards(db), loadCardShapes(db)])
        : [new Map<number, string[]>(), new Map<number, CardShape>()];
      const rowsByKey = await loadKeyRows(db, neededKeys);
      return {
        settings,
        scoringConfig,
        baselines,
        facts,
        identityMonths,
        edhrec,
        pairPoolDepth,
        poolCards,
        keysByCommander,
        sets,
        partners,
        pages,
        rolesByCard,
        shapes,
        rowsByKey,
      };
    });
    onProgress();
    const { settings, scoringConfig, baselines, facts, identityMonths, edhrec, pairPoolDepth, poolCards } = read;
    const { keysByCommander, sets, partners, pages, rolesByCard, shapes, rowsByKey } = read;
    const scoring = scoringConfig.corpus;
    const profiles = new Map(
      [...pages].map(([key, page]) => {
        const p = scaledPrior(edhrecProfiles(page, rolesByCard, shapes), scoringConfig.skeleton.typicalNonlandCards);
        return [key, { roles: JSON.stringify(p.roles), curve: JSON.stringify(p.curve) }] as const;
      }),
    );
    const inputs: Inputs = {
      settings,
      pairPoolDepth,
      poolCards,
      pages,
      profiles,
      scoring,
      keysByCommander,
      rowsByKey,
      baselines,
      facts,
      identityMonths,
    };

    const rows = sets.reduce((sum, s) => sum + setSize(s, inputs), 0);
    // Measured against the last full run: a partial pass after it records only its own commanders' rows.
    const [lastFull] = full
      ? await sql<{ rows: number | null }[]>`
          select (metrics ->> 'rows')::bigint as rows from public.sync_runs
          where job = 'precompute_scores' and status = 'succeeded' and (metrics ->> 'full')::int = 1
          order by finished_at desc limit 1
        `
      : [];
    const previousRows = lastFull?.rows === null || lastFull?.rows === undefined ? undefined : Number(lastFull.rows);
    const metrics: SyncMetrics = {
      full: full ? 1 : 0,
      commanders: sets.length,
      rows,
      partnerCommanders: partners.length,
      edhrecFetchRun: edhrec.fetchRunId ?? 0,
      edhrecPages: pages.size,
    };
    if (full && !force && previousRows !== undefined && previousRows > 0 && rows < previousRows * MIN_ROW_SHARE) {
      const error = `sanity gate: ${rows} score rows (previous full run ${previousRows})`;
      await finishRun(sql, runId, 'failed_sanity', { rowsRead: 0, metrics, error });
      console.error(`precompute_scores: ${error}. Live tables unchanged; re-run with --force if this is expected.`);
      process.exitCode = 1;
      return { status: 'failed_sanity', rows };
    }

    const db = await reserve(sql);
    let written = 0;
    let removed = 0;
    let staged = 0;
    try {
      await db`
        create temp table if not exists stg_scores (
          commander_1 integer not null, commander_2 integer not null, card_id integer not null,
          decks_with double precision not null, commander_decks double precision not null, pool_score double precision not null,
          corpus_value real, weight_scale real, prior_rate real, prior_decks integer, band_decks_with real[]
        )
      `;
      await db`
        create temp table if not exists stg_sets (
          commander_1 integer not null, commander_2 integer not null, use_commander boolean, has_sources boolean, derived boolean,
          edhrec_floor real, edhrec_decks integer, edhrec_role_profile text, edhrec_curve_profile text
        )
      `;
      await db`
        create temp table if not exists stg_pool (
          commander_1 integer not null, commander_2 integer not null, card_id integer not null, pool_score double precision not null
        )
      `;
      await db`
        create temp table if not exists stg_priors (
          commander_1 integer not null, commander_2 integer not null, card_id integer not null, prior_rate real not null, prior_decks integer not null
        )
      `;
      let derived = 0;
      let poolRows = 0;
      let priorRows = 0;
      for (let i = 0; i < sets.length; i += SETS_PER_CHUNK) {
        const result = await mergeChunk(db, sets.slice(i, i + SETS_PER_CHUNK), inputs);
        staged += result.staged;
        written += result.written;
        removed += result.removed;
        derived += result.derived;
        poolRows += result.poolRows;
        priorRows += result.priorRows;
        await heartbeat(sql, runId, staged);
        onProgress();
      }
      metrics.derivedPairs = derived;
      metrics.pairPoolRows = poolRows;
      metrics.pairPriorRows = priorRows;
      if (full) {
        // Commanders with no decks left anywhere have no set any more: their rows go.
        await db`truncate stg_sets`;
        await copyRows(
          db,
          'stg_sets',
          ['commander_1', 'commander_2'],
          sets.map((s) => [s.commander1, s.commander2]),
        );
        removed += await removeDroppedSets(db);
        onProgress();
      }
      const totals = await mergePartnerTotals(db, partners, inputs, full);
      metrics.partnerRows = totals.staged;
      metrics.partnerRowsWritten = totals.written;
      metrics.partnerRowsRemoved = totals.removed;
    } finally {
      db.release();
    }

    metrics.rowsWritten = written;
    metrics.rowsRemoved = removed;
    if (full) {
      await sql`
        insert into public.precompute_state (part, version) values ('scores', ${sql.json({ settings, scoring, pairPoolDepth })})
        on conflict (part) do update set version = excluded.version, updated_at = now()
      `;
    }
    await finishRun(sql, runId, 'succeeded', {
      rowsRead: staged,
      rowsChanged: written + removed,
      metrics,
      summary:
        `precompute_scores: ${sets.length} commanders, ${staged} rows (${written} written, ${removed} removed); ` +
        `${metrics.derivedPairs ?? 0} derived pairs (${metrics.pairPoolRows ?? 0} pool rows, ${metrics.pairPriorRows ?? 0} listings); ` +
        `partner totals for ${partners.length} commanders`,
    });
    return { status: 'succeeded', rows: staged };
  } catch (err) {
    if (runId !== null) {
      const error = err instanceof Error ? err.message : String(err);
      await finishRun(sql, runId, 'failed', { rowsRead: 0, error, ...(full ? { metrics: FULL_RUN } : {}) }).catch(() => {});
    }
    throw err;
  } finally {
    if (!given) await sql.end({ timeout: 5 });
  }
}

/**
 * Whether every score is due again: no full run since the newest baseline has succeeded or is still going (one started by
 * hand, say), and it has tries left. So the next worker takes up a run that a restart cut off.
 */
export async function fullScoresDue(sql: Sql): Promise<boolean> {
  const [row] = await sql<{ due: boolean }[]>`
    select count(r.id) < ${MAX_FULL_TRIES}
       and count(*) filter (where r.status = 'succeeded'
         or r.status = 'running' and r.heartbeat_at > now() - ${SYNC_RUN_STALE_AFTER}::interval) = 0 as due
    from (select max(finished_at) as at from public.sync_runs where job = 'precompute_baseline' and status = 'succeeded') b
    left join public.sync_runs r on r.job = 'precompute_scores' and (r.metrics ->> 'full')::int = 1 and r.started_at >= b.at
    where b.at is not null
    group by b.at
  `;
  return row?.due ?? false;
}

/**
 * Whether app_config.corpus or the corpus score's shape (app_config.scoring.corpus) changed since the last full scores
 * run, which means every score is stale.
 */
export async function scoreSettingsChanged(sql: Sql): Promise<boolean> {
  const [settings, scoringConfig, pairPoolDepth, [state]] = await Promise.all([
    loadServingSettings(sql),
    loadScoringConfig(sql),
    loadPairPoolDepth(sql),
    sql<{ version: { settings?: unknown; scoring?: unknown; pairPoolDepth?: unknown } }[]>`
      select version from public.precompute_state where part = 'scores'
    `,
  ]);
  return (
    canonicalJson(state?.version.settings ?? null) !== canonicalJson(settings) ||
    canonicalJson(state?.version.scoring ?? null) !== canonicalJson(scoringConfig.corpus) ||
    // Before T070 the state had no depth: derivation was off.
    (state?.version.pairPoolDepth ?? 0) !== pairPoolDepth
  );
}
