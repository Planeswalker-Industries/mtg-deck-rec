import { createHash } from 'node:crypto';
import {
  commanderTribes,
  commanderVector,
  creatureTypeIdf,
  creatureTypes,
  findJobs,
  jobStatsOf,
  NO_JOB_STATS,
  namedTypesOf,
  separateJobs,
  SIMILAR_MIN_DECKS,
  similarKeys,
  singleTypePatterns,
  type GradeCard,
  type GradeTagStats,
} from '@mtg/core/scoring';
import {
  countedCardIds,
  IDENTITIES,
  loadCatalog,
  loadCorpusConfig,
  loadCorpusDecks,
  resolveDeck,
  uncountedSources,
  type CatalogCard,
  type CorpusConfig,
  type CorpusDeck,
} from '../lib/corpus';
import { reserve, type ReservedSql, type Sql } from '../lib/db';
import { copyRows } from '../lib/serving';
import { finishRun, startRun } from '../lib/sync-runs';

/**
 * The card grade's inputs (T131), written for Build's requests (`serving_grade_inputs`): each card's jobs, separate jobs
 * and the creature types its text names (`card_stats`), each functional tag's grade idf, corpus share and ordinal
 * (`tags`), each job's stats per colour identity (`job_stats`), each commander set's tag profile and similar keys
 * (`commander_sets`), and the creature types (`grade_globals`). Every number comes from the functions the fit computed
 * its columns with (`@mtg/core/scoring` `grade.ts`), over every counted deck. Runs after the nightly baseline, whose
 * colour baselines weight the jobs; each table is written only where a row changed.
 */

const JOB = 'precompute_grade';
const SOURCE_URI = 'postgres:corpus.decks';
/** precompute_state's part for the grade: the request falls back to the mode's scorer while it is missing. */
export const GRADE_STATE_PART = 'grade';
/** grade_globals' one row. */
const GLOBALS_KEY = 'inputs';

/** A card as the grade reads it: the catalog's facts, its text and type line, and its functional tags by ordinal. */
export interface GradeSourceCard {
  card: GradeCard;
  typeLine: string;
  /** Oracle text of every face, lower case. */
  text: string;
}

/** What the precompute reads, in memory. */
export interface GradeSource {
  minDecks: number;
  /** Non-deleted cards by id, ascending. */
  cards: ReadonlyMap<number, GradeSourceCard>;
  /** card id → functional tags (parents included) by ordinal; deleted cards' tags included, as the fit read them. */
  cardTags: ReadonlyMap<number, readonly number[]>;
  /** Ordinal → functional tag uuid (holes where a tag left). */
  tagIds: readonly (string | undefined)[];
  /** Functional tag uuid → its functional ancestors' uuids. */
  ancestors: Readonly<Record<string, readonly string[]>>;
  /** card id → colour baseline counts (card_global_stats). */
  baselines: ReadonlyMap<number, { decksWith: number; eligibleDecks: number }>;
  /** Commander keys with stats: 'id' or 'id:id' → id, commanders, counted decks, colour identity. */
  keys: ReadonlyMap<string, { id: number; commanderIds: readonly number[]; decks: number; identity: number }>;
  /** 'id' or 'id:id' → nonland slots and slots per tag ordinal over the key's counted decks. */
  keyTags: ReadonlyMap<string, { slots: number; counts: Float64Array }>;
  /** Every commander_sets row, (commander 1, commander 2 or 0). */
  sets: readonly (readonly [number, number])[];
}

export interface GradeTables {
  /** Ordinal → [grade idf, corpus share]; ordinals without a functional tag are absent. */
  tagStats: Map<number, readonly [number, number]>;
  cards: { cardId: number; jobs: string[]; separate: number; named: string[] }[];
  jobStats: { tagId: string; identity: number; median: number; playByMv: number[] }[];
  sets: {
    c1: number;
    c2: number;
    tagSlots: number;
    tagCounts: Float64Array;
    similarKeyIds: number[];
    similarWeights: number[];
  }[];
  creatureTypes: [string, number][];
}

const keyOf = (c1: number, c2: number) => (c2 === 0 ? `${c1}` : `${c1}:${c2}`);

/** The grade's tables from what the precompute read: pure, so a test can check it against the fit's functions. */
export function gradeTables(source: GradeSource): GradeTables {
  const width = source.tagIds.length;
  // The tags' grade idf over tagged cards, and their share of nonland slots over every counted deck.
  const cardsWithTag = new Float64Array(width);
  for (const list of source.cardTags.values()) for (const t of list) cardsWithTag[t] = (cardsWithTag[t] ?? 0) + 1;
  const globalTags = new Float64Array(width);
  let globalSlots = 0;
  for (const profile of source.keyTags.values()) {
    globalSlots += profile.slots;
    for (let t = 0; t < width; t++) globalTags[t] = (globalTags[t] ?? 0) + (profile.counts[t] ?? 0);
  }
  const idf = new Float64Array(width);
  const share = new Float64Array(width);
  const tagStats = new Map<number, readonly [number, number]>();
  for (let t = 0; t < width; t++) {
    if (source.tagIds[t] === undefined) continue;
    idf[t] = Math.log(source.cardTags.size / Math.max(1, cardsWithTag[t] ?? 0));
    share[t] = (globalTags[t] ?? 0) / Math.max(1, globalSlots);
    tagStats.set(t, [idf[t] ?? 0, share[t] ?? 0]);
  }
  const stats: GradeTagStats = { idf: (t) => idf[t] ?? 0, share: (t) => share[t] ?? 0 };

  // Jobs, separate jobs and each job's stats per colour identity, weighted by the colour baselines.
  const gradeCards = new Map([...source.cards].map(([id, c]) => [id, c.card]));
  const tagIds = source.tagIds.map((id) => id ?? '');
  const jobs = findJobs({ tagIds, cardTags: source.cardTags, ancestors: source.ancestors }, gradeCards);
  const play = new Map<number, number>();
  for (const [id, b] of source.baselines) {
    const rate = b.eligibleDecks >= source.minDecks ? b.decksWith / Math.max(b.eligibleDecks, 1) : 0;
    if (rate > 0) play.set(id, rate);
  }
  const jobStats: GradeTables['jobStats'] = [];
  for (const job of [...jobs.isJob].sort((a, b) => a - b)) {
    for (let identity = 0; identity < IDENTITIES; identity++) {
      const s = jobStatsOf({ cards: gradeCards, jobs, play }, job, identity);
      if (s === NO_JOB_STATS) continue;
      const playByMv: number[] = [];
      for (const [mv, p] of s.playByValue) {
        if (!Number.isInteger(mv) || mv < 0) throw new Error(`${JOB}: job ${tagIds[job]} holds a card at mana value ${mv}.`);
        playByMv[mv] = p;
      }
      jobStats.push({ tagId: tagIds[job]!, identity, median: s.median, playByMv: Array.from(playByMv, (p) => p ?? 0) });
    }
  }

  const typeEntries = creatureTypeIdf([...source.cards.values()].map((c) => c.typeLine));
  const types = creatureTypes(typeEntries);
  const patterns = singleTypePatterns(typeEntries.map(([t]) => t));
  const cards = [...source.cards].map(([cardId, c]) => {
    const own = jobs.cardJobs.get(cardId) ?? [];
    return {
      cardId,
      jobs: own.map((t) => tagIds[t]!),
      separate: own.length > 0 ? separateJobs(own, jobs) : 0,
      named: namedTypesOf(c.text, patterns),
    };
  });

  // Similar commanders: each key with enough decks, by its commanders' content; then every set's nearest keys.
  const commandersOf = (ids: readonly number[]) =>
    ids.map((id) => ({ typeLine: source.cards.get(id)?.typeLine ?? '', text: source.cards.get(id)?.text ?? '' }));
  const vectorOf = (ids: readonly number[]) =>
    commanderVector(
      ids.map((id) => source.cardTags.get(id) ?? []),
      stats,
      commanderTribes(commandersOf(ids), types),
      types,
    );
  const keyVectors = new Map<string, Map<string, number>>();
  for (const [key, k] of source.keys) if (k.decks >= SIMILAR_MIN_DECKS) keyVectors.set(key, vectorOf(k.commanderIds));
  const sets = source.sets.map(([c1, c2]) => {
    const key = keyOf(c1, c2);
    const ids = c2 === 0 ? [c1] : [c1, c2];
    // The similar keys' own profiles are their rows' `tag_counts`: a request sums them (`serving_grade_inputs`).
    const similar = similarKeys(keyVectors.get(key) ?? vectorOf(ids), keyVectors, key);
    const own = source.keyTags.get(key);
    return {
      c1,
      c2,
      tagSlots: own?.slots ?? 0,
      tagCounts: own?.counts ?? new Float64Array(width),
      similarKeyIds: similar.map((s) => source.keys.get(s.key)!.id),
      similarWeights: similar.map((s) => s.weight),
    };
  });
  return { tagStats, cards, jobStats, sets, creatureTypes: typeEntries };
}

/**
 * Nonland slots per tag over each key's counted decks, as the stats count decks (`tallyDecks`): the sources the config
 * counts, a deck posted on two sites once, and only the cards its owner chose (`countedCardIds`).
 */
export async function keyTagProfiles(
  decks: AsyncIterable<CorpusDeck>,
  catalog: ReadonlyMap<number, CatalogCard>,
  config: CorpusConfig,
  cardTags: ReadonlyMap<number, readonly number[]>,
  width: number,
): Promise<Map<string, { slots: number; counts: Float64Array }>> {
  const uncounted = new Set(uncountedSources(config));
  const sourceByContent = new Map<string, string>();
  // Per key, its counted decks' nonland cards: tags are added once per card at the end, not once per deck.
  const cardCounts = new Map<string, Map<number, number>>();
  for await (const deck of decks) {
    if (uncounted.has(deck.source)) continue;
    const resolved = resolveDeck(deck, catalog, config);
    if (!resolved.ok) continue;
    const first = sourceByContent.get(deck.contentHash);
    if (first === undefined) sourceByContent.set(deck.contentHash, deck.source);
    else if (first !== deck.source) continue;
    let counts = cardCounts.get(resolved.deck.key);
    if (!counts) cardCounts.set(resolved.deck.key, (counts = new Map()));
    for (const id of countedCardIds({ cardIds: resolved.deck.cardIds, appPlacedIds: deck.appPlacedIds })) {
      if (catalog.get(id)?.isLand !== false) continue;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  const profiles = new Map<string, { slots: number; counts: Float64Array }>();
  for (const [key, counts] of cardCounts) {
    const profile = { slots: 0, counts: new Float64Array(width) };
    for (const [id, n] of counts) {
      profile.slots += n;
      for (const t of cardTags.get(id) ?? []) profile.counts[t] = (profile.counts[t] ?? 0) + n;
    }
    profiles.set(key, profile);
  }
  return profiles;
}

/** A Postgres array literal for COPY. Text elements are quoted. */
function pgArray(values: ArrayLike<number> | readonly string[]): string {
  const items = Array.from(values as ArrayLike<number | string>, (v) =>
    typeof v === 'string' ? `"${v.replace(/["\\]/g, (c) => `\\${c}`)}"` : String(v),
  );
  return `{${items.join(',')}}`;
}

/** Reads what the grade needs, and assigns an ordinal to each functional tag that has none (append-only). */
async function readSource(db: ReservedSql, config: CorpusConfig): Promise<{ source: GradeSource; catalog: Map<number, CatalogCard> }> {
  const catalog = await loadCatalog(db);
  await db`
    with fresh as (
      select f.tag_id, row_number() over (order by f.tag_id) as n
      from public.functional_tags f
      join public.tags t on t.id = f.tag_id
      where t.grade_ordinal is null
    )
    update public.tags t
    set grade_ordinal = (select coalesce(max(grade_ordinal), -1) from public.tags) + fresh.n
    from fresh where t.id = fresh.tag_id
  `;
  const [tagRows, ancestorRows, cardRows, cardTagRows, baselineRows, keyRows, setRows] = await Promise.all([
    db<{ id: string; ordinal: number }[]>`
      select t.id::text as id, t.grade_ordinal as ordinal
      from public.tags t join public.functional_tags f on f.tag_id = t.id
      order by t.grade_ordinal`,
    db<{ tag: string; ancestors: string[] }[]>`
      select tc.descendant_id::text as tag, array_agg(tc.ancestor_id::text order by tc.ancestor_id) as ancestors
      from public.tag_closure tc
      join public.functional_tags d on d.tag_id = tc.descendant_id
      join public.functional_tags a on a.tag_id = tc.ancestor_id
      where tc.depth > 0
      group by tc.descendant_id`,
    db<{ id: number; type_line: string; text: string }[]>`
      select c.id, c.type_line,
             lower(concat_ws(' ', c.oracle_text, (
               select string_agg(f ->> 'oracle_text', ' ')
               from jsonb_array_elements(case when jsonb_typeof(c.card_faces) = 'array' then c.card_faces else '[]'::jsonb end) f
             ))) as text
      from public.cards c
      where c.deleted_at is null
      order by c.id`,
    // The functional tags with their parents, as the fit's snapshot read them (`loadContent`).
    db<{ card_id: number; tags: string[] }[]>`
      select x.card_id, array_agg(distinct x.tag_id::text) as tags
      from (
        select ct.card_id, tc.ancestor_id as tag_id
        from public.card_tags ct
        join public.tag_closure tc on tc.descendant_id = ct.tag_id
        union all
        select ct.card_id, ct.tag_id from public.card_tags ct
      ) x
      join public.functional_tags f on f.tag_id = x.tag_id
      group by x.card_id`,
    db<{ card_id: number; decks_with: number; eligible_decks: number }[]>`
      select card_id, decks_with, eligible_decks from public.card_global_stats`,
    db<{ id: number; commander_1: number; commander_2: number | null; deck_count: number; color_identity: number }[]>`
      select k.id, k.commander_1, k.commander_2, s.deck_count, k.color_identity
      from public.commander_keys k join public.commander_stats s on s.commander_key_id = k.id`,
    db<{ commander_1: number; commander_2: number }[]>`
      select commander_1, commander_2 from public.commander_sets order by commander_1, commander_2`,
  ]);

  const ordinal = new Map(tagRows.map((r) => [r.id, r.ordinal]));
  const tagIds: (string | undefined)[] = [];
  for (const r of tagRows) tagIds[r.ordinal] = r.id;
  const cardTags = new Map<number, number[]>();
  for (const r of cardTagRows)
    cardTags.set(
      r.card_id,
      r.tags.map((t) => ordinal.get(t)!).filter((t) => t !== undefined),
    );
  const cards = new Map<number, GradeSourceCard>();
  for (const r of cardRows) {
    const c = catalog.get(r.id);
    if (!c) continue;
    cards.set(r.id, {
      card: { manaValue: c.manaValue, identity: c.colorIdentity, legal: c.legal, isBasicLand: c.isBasicLand, nonland: !c.isLand },
      typeLine: r.type_line,
      text: r.text,
    });
  }
  const keys = new Map(
    keyRows.map((k) => [
      keyOf(k.commander_1, k.commander_2 ?? 0),
      {
        id: k.id,
        commanderIds: k.commander_2 === null ? [k.commander_1] : [k.commander_1, k.commander_2],
        decks: k.deck_count,
        identity: k.color_identity,
      },
    ]),
  );
  const keyTags = await keyTagProfiles(loadCorpusDecks(db), catalog, config, cardTags, tagIds.length);
  return {
    catalog,
    source: {
      minDecks: config.minDecks,
      cards,
      cardTags,
      tagIds,
      ancestors: Object.fromEntries(ancestorRows.map((r) => [r.tag, r.ancestors])),
      baselines: new Map(baselineRows.map((r) => [r.card_id, { decksWith: r.decks_with, eligibleDecks: r.eligible_decks }])),
      keys,
      keyTags,
      sets: setRows.map((r) => [r.commander_1, r.commander_2] as const),
    },
  };
}

/** The state's stamp: a hash of what the request caches, so it can tell a cache from an older pass apart. */
export function gradeStamp(minDecks: number, tables: Pick<GradeTables, 'tagStats' | 'creatureTypes'>): string {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([minDecks, tables.creatureTypes, [...tables.tagStats].sort((a, b) => a[0] - b[0])]));
  return hash.digest('hex').slice(0, 16);
}

/** Writes each table where it changed; returns the rows written per table. */
async function writeTables(db: ReservedSql, tables: GradeTables, minDecks: number): Promise<Record<string, number>> {
  const n = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  await db`create temp table stg_grade_tags (ordinal smallint primary key, idf double precision, share double precision) on commit drop`;
  await copyRows(
    db,
    'stg_grade_tags',
    ['ordinal', 'idf', 'share'],
    [...tables.tagStats].map(([o, [idf, share]]) => [o, idf, share]),
  );
  const tags = await n(db`
    with changed as (
      update public.tags t set grade_idf = s.idf, grade_corpus_share = s.share
      from stg_grade_tags s
      where t.grade_ordinal = s.ordinal and (t.grade_idf, t.grade_corpus_share) is distinct from (s.idf, s.share)
      returning 1
    ), gone as (
      update public.tags t set grade_idf = null, grade_corpus_share = null
      where t.grade_ordinal is not null and t.grade_idf is not null
        and not exists (select 1 from stg_grade_tags s where s.ordinal = t.grade_ordinal)
      returning 1
    )
    select ((select count(*) from changed) + (select count(*) from gone))::int as n`);

  await db`create temp table stg_grade_cards (card_id integer primary key, jobs uuid[], separate smallint, named text[]) on commit drop`;
  await copyRows(
    db,
    'stg_grade_cards',
    ['card_id', 'jobs', 'separate', 'named'],
    tables.cards.map((c) => [c.cardId, pgArray(c.jobs), c.separate, pgArray(c.named)]),
  );
  const cards = await n(db`
    with changed as (
      update public.card_stats s set job_tag_ids = g.jobs, separate_jobs = g.separate, named_types = g.named
      from stg_grade_cards g
      where s.card_id = g.card_id
        and (s.job_tag_ids, s.separate_jobs, s.named_types) is distinct from (g.jobs, g.separate, g.named)
      returning 1
    )
    select count(*)::int as n from changed`);

  await db`
    create temp table stg_job_stats (tag_id uuid, identity smallint, median_mv double precision, play_by_mv double precision[],
                                     primary key (tag_id, identity)) on commit drop`;
  await copyRows(
    db,
    'stg_job_stats',
    ['tag_id', 'identity', 'median_mv', 'play_by_mv'],
    tables.jobStats.map((j) => [j.tagId, j.identity, j.median, pgArray(j.playByMv)]),
  );
  const jobsRemoved = await n(db`
    with gone as (
      delete from public.job_stats j
      where not exists (select 1 from stg_job_stats s where s.tag_id = j.tag_id and s.identity = j.identity)
      returning 1
    )
    select count(*)::int as n from gone`);
  const jobsUpdated = await n(db`
    with changed as (
      update public.job_stats j set median_mv = s.median_mv, play_by_mv = s.play_by_mv
      from stg_job_stats s
      where j.tag_id = s.tag_id and j.identity = s.identity and (j.median_mv, j.play_by_mv) is distinct from (s.median_mv, s.play_by_mv)
      returning 1
    )
    select count(*)::int as n from changed`);
  const jobsInserted = await n(db`
    with added as (
      insert into public.job_stats (tag_id, identity, median_mv, play_by_mv)
      select tag_id, identity, median_mv, play_by_mv from stg_job_stats
      on conflict (tag_id, identity) do nothing
      returning 1
    )
    select count(*)::int as n from added`);

  await db`
    create temp table stg_grade_sets (commander_1 integer, commander_2 integer, tag_slots double precision, tag_counts real[],
      similar_key_ids integer[], similar_weights double precision[], primary key (commander_1, commander_2)) on commit drop`;
  await copyRows(
    db,
    'stg_grade_sets',
    ['commander_1', 'commander_2', 'tag_slots', 'tag_counts', 'similar_key_ids', 'similar_weights'],
    tables.sets.map((s) => [s.c1, s.c2, s.tagSlots, pgArray(s.tagCounts), pgArray(s.similarKeyIds), pgArray(s.similarWeights)]),
  );
  const sets = await n(db`
    with changed as (
      update public.commander_sets c set
        tag_slots = s.tag_slots, tag_counts = s.tag_counts, similar_key_ids = s.similar_key_ids, similar_weights = s.similar_weights
      from stg_grade_sets s
      where c.commander_1 = s.commander_1 and c.commander_2 = s.commander_2
        and (c.tag_slots, c.tag_counts, c.similar_key_ids, c.similar_weights)
          is distinct from (s.tag_slots, s.tag_counts, s.similar_key_ids, s.similar_weights)
      returning 1
    )
    select count(*)::int as n from changed`);

  const globals = { creatureTypes: tables.creatureTypes, minDecks };
  const state = { minDecks, stamp: gradeStamp(minDecks, tables) };
  const globalRows = await n(db`
    with changed as (
      insert into public.grade_globals as g (key, value) values (${GLOBALS_KEY}, ${db.json(globals)})
      on conflict (key) do update set value = excluded.value where g.value is distinct from excluded.value
      returning 1
    )
    select count(*)::int as n from changed`);
  const stateRows = await n(db`
    with changed as (
      insert into public.precompute_state as p (part, version) values (${GRADE_STATE_PART}, ${db.json(state)})
      on conflict (part) do update set version = excluded.version, updated_at = now() where p.version is distinct from excluded.version
      returning 1
    )
    select count(*)::int as n from changed`);
  return {
    tags,
    cards,
    jobStats: jobsRemoved + jobsUpdated + jobsInserted,
    sets,
    globals: globalRows + stateRows,
  };
}

/**
 * Builds and writes the grade's inputs (`cli precompute:grade`; the worker runs it after the nightly baseline). Returns
 * the rows written per table: a second pass over unchanged data writes none.
 */
export async function precomputeGrade(sql: Sql): Promise<Record<string, number>> {
  const start = await startRun(sql, JOB, { uri: SOURCE_URI, updatedAt: new Date().toISOString() }, true);
  if (start.kind === 'skipped') return {};
  const runId = start.runId;
  const db = await reserve(sql);
  try {
    const config = await loadCorpusConfig(db);
    await db`begin`;
    try {
      const { source } = await readSource(db, config);
      const tables = gradeTables(source);
      const written = await writeTables(db, tables, config.minDecks);
      await db`commit`;
      const total = Object.values(written).reduce((a, b) => a + b, 0);
      await finishRun(sql, runId, 'succeeded', {
        rowsRead: source.cards.size,
        rowsChanged: total,
        metrics: written,
        summary:
          `${JOB}: ${tables.cards.length} cards, ${tables.jobStats.length} job rows, ${tables.sets.length} commander sets; ` +
          `written ${Object.entries(written)
            .map(([k, v]) => `${k} ${v}`)
            .join(', ')}`,
      });
      return written;
    } catch (err) {
      await db`rollback`.catch(() => {});
      throw err;
    }
  } catch (err) {
    await finishRun(sql, runId, 'failed', { rowsRead: 0, error: err instanceof Error ? err.message : String(err) }).catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}
