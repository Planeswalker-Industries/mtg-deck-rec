import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  gradeInputsReader,
  mergeGradePayloads,
  parseGradeGlobals,
  parseGradePayload,
  type GradeInputsOf,
  type LearnedGradeInput,
} from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import type { Sql } from '../lib/db';

/**
 * Served equals fitted (T131 Task 10): for sampled commander sets and cards, the grade columns a Build request computes
 * from `serving_grade_inputs` (`gradeInputsReader`) against the ones the fit computes (`gradeInputOf` in `eval-ranker.ts`)
 * over a snapshot of the same database, every counted deck its base. Each column must agree to `PARITY_TOLERANCE`.
 */

/** Served and fitted columns agree to this: well above float rounding, well below anything a weight could notice. */
const PARITY_TOLERANCE = 1e-6;
/** Cards per commander set: half from the set's own scores, half drawn from the legal spells its colours allow. */
const CARDS_PER_SET = 20;
/** Of a tournament request's cards, this many come through the build pool's read, the rest through the extras' read. */
const TOURNAMENT_POOL_CARDS = 12;

const COLUMNS: (keyof LearnedGradeInput)[] = [
  'efficiencyBest',
  'efficiencyMean',
  'jobShare',
  'jobsAtOnce',
  'noJob',
  'logPrice',
  'noPrice',
  'commanderTagProfile',
  'commanderTagsCosine',
  'untagged',
  'commanderTribe',
  'namesCommanderTribe',
  'commanderKeywords',
  'similarRateLogit',
  'similarTags',
];

/** The similar-commander columns: a set with no commander_sets row reads none served, by design. */
const SIMILAR_COLUMNS = new Set<keyof LearnedGradeInput>(['similarRateLogit', 'similarTags', 'commanderTagProfile']);

interface ParitySet {
  sample: string;
  c1: number;
  c2: number;
  name: string;
  /** No commander_sets row: the served similar columns are expected to differ. */
  noRow: boolean;
  tournament: boolean;
}

/** The sets: the four samples of the owner's page, plus a set with no decks, a derived pair, a tournament request and one with no row. */
async function pickSets(sql: Sql): Promise<ParitySet[]> {
  const rows = await sql<{ sample: string; c1: number; c2: number; name: string; no_row: boolean }[]>`
    with keyed as (
      select s.commander_1 as c1, s.commander_2 as c2, s.derived, k.color_identity, coalesce(st.deck_count, 0) as decks,
             md5('grade-parity:' || s.commander_1 || ':' || s.commander_2) as draw
      from public.commander_sets s
      left join public.commander_keys k on k.commander_1 = s.commander_1 and coalesce(k.commander_2, 0) = s.commander_2
      left join public.commander_stats st on st.commander_key_id = k.id
    ),
    picked as (
      (select 'top 50' as sample, c1, c2, false as no_row from keyed where decks > 0 order by decks desc limit 3)
      union all (select 'thin data', c1, c2, false from keyed where decks between 1 and 19 and c2 = 0 order by draw limit 2)
      union all (select 'two commanders', c1, c2, false from keyed where c2 <> 0 and decks >= 20 order by draw limit 1)
      union all (select 'derived pair', c1, c2, false from keyed where derived order by draw limit 1)
      union all (select 'one colour', c1, c2, false from keyed where c2 = 0 and color_identity in (1, 2, 4, 8, 16) and decks >= 20 order by draw limit 1)
      union all (select 'five colours', c1, c2, false from keyed where c2 = 0 and color_identity = 31 and decks >= 20 order by draw limit 1)
      union all (select 'no decks', c1, c2, false from keyed where decks = 0 and c2 = 0 order by draw limit 1)
      union all (
        select 'no commander_sets row', c.id, 0, true from public.cards c
        where c.can_be_commander and c.legal_commander = 'legal' and c.deleted_at is null
          and not exists (select 1 from public.commander_sets s where s.commander_1 = c.id and s.commander_2 = 0)
        order by md5('grade-parity:' || c.id) limit 1)
    )
    select p.sample, p.c1, p.c2, p.no_row,
           concat_ws(' + ', a.name, b.name) as name
    from picked p
    join public.cards a on a.id = p.c1
    left join public.cards b on b.id = p.c2
  `;
  return rows.map((r, i) => ({ sample: r.sample, c1: r.c1, c2: r.c2, name: r.name, noRow: r.no_row, tournament: i === 0 }));
}

/** Half the set's own best-scored cards, half legal spells its colours allow, drawn by a seed. */
async function pickCards(sql: Sql, set: ParitySet): Promise<number[]> {
  const half = CARDS_PER_SET / 2;
  const own = await sql<{ card_id: number }[]>`
    select card_id from public.commander_card_scores
    where commander_1 = ${set.c1} and commander_2 = ${set.c2}
    order by pool_score desc limit ${half}`;
  const ids = (set.c2 === 0 ? [set.c1] : [set.c1, set.c2]) as number[];
  const drawn = await sql<{ id: number }[]>`
    with mask as (select bit_or(color_identity) as m from public.cards where id = any (${ids}::int[]))
    select c.id from public.cards c, mask
    where c.deleted_at is null and c.legal_commander = 'legal' and (c.color_identity & ~mask.m) = 0
      and not (c.id = any (${own.map((r) => r.card_id)}::int[])) and not (c.id = any (${ids}::int[]))
    order by md5('grade-parity:' || ${set.c1} || ':' || c.id) limit ${CARDS_PER_SET - own.length}`;
  return [...own.map((r) => r.card_id), ...drawn.map((r) => r.id)];
}

async function gradeInputs(sql: Sql, commanderIds: readonly number[], cardIds: readonly number[]): Promise<unknown> {
  const [row] = await sql<
    { v: unknown }[]
  >`select public.serving_grade_inputs(${commanderIds as number[]}::int[], ${cardIds as number[]}::int[]) as v`;
  return row?.v;
}

export interface ParityResult {
  file: string;
  pairs: number;
  failures: number;
}

/** Compares the served columns with the fit's for every sampled pair; writes a report and returns how many disagree. */
export async function gradeParity({
  sql,
  inputsFor,
  shrinkAlpha,
  describe,
}: {
  sql: Sql;
  /** The fit's grade columns for a commander set ('id' or 'id:id') over the snapshot's world. */
  inputsFor: (key: string, commanderIds: readonly number[]) => GradeInputsOf;
  shrinkAlpha: number;
  describe: string;
}): Promise<ParityResult> {
  const [globalsRow] = await sql<{ v: unknown }[]>`select public.serving_grade_globals() as v`;
  const globals = parseGradeGlobals(globalsRow?.v);
  if (!globals) throw new Error('eval:grade --parity: no grade precompute has run (cli precompute --part grade).');
  const names = new Map<number, string>();
  const maxDiff = new Map<keyof LearnedGradeInput, number>(COLUMNS.map((c) => [c, 0]));
  const failures: string[] = [];
  const expected: string[] = [];
  let pairs = 0;
  const sets = await pickSets(sql);
  for (const set of sets) {
    const commanderIds = set.c2 === 0 ? [set.c1] : [set.c1, set.c2];
    const key = commanderIds.join(':');
    const cardIds = await pickCards(sql, set);
    for (const r of await sql<{ id: number; name: string }[]>`select id, name from public.cards where id = any (${cardIds}::int[])`)
      names.set(r.id, r.name);
    // A tournament request reads its extras' grade beside the pool's, and merges the two.
    const payload = set.tournament
      ? mergeGradePayloads(
          parseGradePayload(await gradeInputs(sql, commanderIds, cardIds.slice(0, TOURNAMENT_POOL_CARDS))),
          parseGradePayload(await gradeInputs(sql, commanderIds, cardIds.slice(TOURNAMENT_POOL_CARDS))),
        )
      : parseGradePayload(await gradeInputs(sql, commanderIds, cardIds));
    const served = gradeInputsReader(payload, globals, shrinkAlpha);
    const fitted = inputsFor(key, commanderIds);
    for (const id of cardIds) {
      pairs++;
      const a = served(id);
      const b = fitted(id);
      for (const column of COLUMNS) {
        const diff = Math.abs(a[column] - b[column]);
        const line = `${set.sample} (${set.name}), ${names.get(id) ?? id}: ${column} served ${a[column]}, fitted ${b[column]}`;
        if (diff <= PARITY_TOLERANCE) {
          maxDiff.set(column, Math.max(maxDiff.get(column) ?? 0, diff));
        } else if (set.noRow && SIMILAR_COLUMNS.has(column)) {
          expected.push(line);
        } else {
          failures.push(line);
        }
      }
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `grade-parity-${stamp}.md`);
  const lines = [
    '# Card grade: served against fitted (T131 Task 10)',
    '',
    describe,
    '',
    `${pairs} (commander set, card) pairs over ${sets.length} sets; tolerance ${PARITY_TOLERANCE}. ` +
      `${failures.length === 0 ? 'Every column agrees.' : `${failures.length} columns disagree.`}`,
    '',
    '| Sample | Commanders |',
    '|---|---|',
    ...sets.map((s) => `| ${s.sample}${s.tournament ? ' (as a tournament request: two reads merged)' : ''} | ${s.name} |`),
    '',
    '| Column | Largest difference where it agrees |',
    '|---|---|',
    ...COLUMNS.map((c) => `| ${c} | ${(maxDiff.get(c) ?? 0).toExponential(2)} |`),
    '',
    ...(failures.length ? ['## Disagreements', '', ...failures.map((f) => `- ${f}`), ''] : []),
    ...(expected.length
      ? [
          '## Expected: a commander set with no commander_sets row',
          '',
          'Served reads no profile and no similar commanders for such a set (the serving design); the fit computes them.',
          '',
          ...expected.map((f) => `- ${f}`),
          '',
        ]
      : []),
  ];
  writeFileSync(file, lines.join('\n'));
  return { file, pairs, failures: failures.length };
}
