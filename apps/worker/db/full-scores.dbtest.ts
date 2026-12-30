import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { precomputeBaseline, precomputeCommanders } from '../src/jobs/precompute-commanders';
import { fullScoresDue, precomputeScores } from '../src/jobs/precompute-scores';
import { gradeDue } from '../src/jobs/serve';
import { connect } from '../src/lib/db';

/** The nightly scores: when they are due, and what they clear away. `run.mjs` makes the database these write to. */
if (!process.env.DATABASE_URL?.endsWith('/worker_checks')) throw new Error('Run these with `yarn workspace @mtg/worker test:db`.');

const sql = connect();
afterAll(() => sql.end({ timeout: 5 }));

const LIESA = 'Liesa, Forgotten Archangel';
const SOL_RING = 'Sol Ring';
const SCORE_TABLES = ['commander_card_scores', 'commander_pair_pool', 'commander_card_priors', 'commander_sets'] as const;

const idOf = async (name: string): Promise<number> => {
  const [card] = await sql<{ id: number }[]>`select id from public.cards where name = ${name}`;
  if (!card) throw new Error(`the fixture has no ${name}`);
  return card.id;
};
/** A run that started this many minutes ago and took one; a running one last beat then too. */
const run = (job: string, status: string, minutesAgo: number, full = false) => sql`
  insert into public.sync_runs (job, status, worker_id, started_at, heartbeat_at, finished_at, metrics)
  values (${job}::public.sync_job, ${status}, 'test', now() - make_interval(mins => ${minutesAgo}), now() - make_interval(mins => ${minutesAgo}),
    ${status === 'running' ? null : sql`now() - make_interval(mins => ${minutesAgo - 1})`}, ${full ? sql.json({ full: 1 }) : null})
`;
/** How many rows each table holds for this commander. */
const rowsOf = (commander: number) =>
  Promise.all(SCORE_TABLES.map(async (table) => (await sql`select 1 from public.${sql(table)} where commander_1 = ${commander}`).length));

beforeEach(async () => {
  await sql`
    truncate corpus.decks, corpus.dirty_commanders, corpus.edhrec_commanders, corpus.edhrec_commander_cards, corpus.collate_state,
      public.sync_runs, public.commander_card_scores, public.commander_sets, public.commander_pair_pool, public.commander_card_priors,
      public.partner_card_totals, public.search_index_queue
      restart identity cascade
  `;
  await sql`delete from public.commander_keys`;
  await sql`update public.app_config set value = value || '{"edhrecPriorCap": 0}' where key = 'corpus'`;
});

describe('every score is due', () => {
  it('after a baseline, until a full run succeeds: a partial one is not enough', async () => {
    expect(await fullScoresDue(sql)).toBe(false);
    await run('precompute_scores', 'succeeded', 60, true);
    await run('precompute_baseline', 'succeeded', 50);
    await run('precompute_scores', 'succeeded', 40);
    expect(await fullScoresDue(sql)).toBe(true);
    await run('precompute_scores', 'succeeded', 30, true);
    expect(await fullScoresDue(sql)).toBe(false);
  });

  it('again when a run was cut off, but not for ever', async () => {
    await run('precompute_baseline', 'succeeded', 50);
    await run('precompute_scores', 'abandoned', 40, true);
    await run('precompute_scores', 'failed', 30, true);
    expect(await fullScoresDue(sql)).toBe(true);
    await run('precompute_scores', 'abandoned', 20, true);
    expect(await fullScoresDue(sql)).toBe(false);
    await run('precompute_baseline', 'succeeded', 10);
    expect(await fullScoresDue(sql)).toBe(true);
  });

  it('not while one is going, unless its process died', async () => {
    await run('precompute_baseline', 'succeeded', 50);
    await run('precompute_scores', 'running', 0, true);
    expect(await fullScoresDue(sql)).toBe(false);
    await sql`update public.sync_runs set heartbeat_at = now() - interval '1 day' where status = 'running'`;
    expect(await fullScoresDue(sql)).toBe(true);
  });

  it('counting the runs the job itself records, one that fails included', async () => {
    await run('precompute_baseline', 'succeeded', 50);
    await sql`update public.app_config set value = value || '{"edhrecPriorCap": 100}' where key = 'corpus'`;
    // A page with no record of the collation that wrote it: every full run fails.
    await sql`
      insert into corpus.edhrec_commanders (slug, commander_1, deck_count, fetched_at) values ('liesa', ${await idOf(LIESA)}, 100, now())
    `;
    for (let i = 0; i < 3; i++) {
      expect(await fullScoresDue(sql)).toBe(true);
      await expect(precomputeScores({ sql })).rejects.toThrow(/no record/);
    }
    expect(await fullScoresDue(sql)).toBe(false);
  });
});

it("the grade's inputs are due once after each baseline", async () => {
  expect(await gradeDue(sql)).toBe(false);
  await run('precompute_grade', 'succeeded', 60);
  await run('precompute_baseline', 'succeeded', 50);
  expect(await gradeDue(sql)).toBe(true);
  await run('precompute_grade', 'failed', 40);
  expect(await gradeDue(sql)).toBe(false);
});

describe('a full run', () => {
  beforeEach(async () => {
    await sql`
      insert into corpus.decks (source, source_deck_id, commander_card_ids, color_identity, card_ids, basic_lands, updated_month, content_hash)
      values ('archidekt', 'one', ${[await idOf(LIESA)]}, 31, ${[await idOf(SOL_RING)]}, 30, '2026-12-01', ${Buffer.from('one')})
    `;
    await precomputeCommanders(sql);
  });

  it('follows the baseline, which leaves the scores to it, and says when it gets somewhere', async () => {
    await sql`truncate public.sync_runs`;
    expect(await precomputeBaseline(sql)).toBe('succeeded');
    expect(await fullScoresDue(sql)).toBe(true);
    let progress = 0;
    await precomputeScores({ sql, onProgress: () => progress++ });
    expect(progress).toBeGreaterThan(1);
    expect(await fullScoresDue(sql)).toBe(false);
  });

  it('clears away a commander with no decks left, one an earlier run was cut off clearing too, and nothing else', async () => {
    const [liesa, gone, halfGone, card] = [
      await idOf(LIESA),
      await idOf('Thrasios, Triton Hero'),
      await idOf('Tymna the Weaver'),
      await idOf(SOL_RING),
    ];
    const before = await rowsOf(liesa);
    expect(before[0]).toBeGreaterThan(0);
    // Each alone and in a pair, since only a pair has a pool of its own.
    for (const c of [gone, halfGone]) {
      for (const partner of [0, liesa])
        await sql`insert into public.commander_sets (commander_1, commander_2, use_commander, has_sources) values (${c}, ${partner}, true, true)`;
      await sql`insert into public.commander_pair_pool (commander_1, commander_2, card_id, pool_score) values (${c}, ${liesa}, ${card}, 1)`;
      await sql`
        insert into public.commander_card_priors (commander_1, commander_2, card_id, prior_rate, prior_decks) values (${c}, ${liesa}, ${card}, 0.5, 10)
      `;
    }
    await sql`
      insert into public.commander_card_scores (commander_1, commander_2, card_id, decks_with, commander_decks, pool_score)
      values (${gone}, 0, ${card}, 1, 1, 1)
    `;
    expect(await rowsOf(gone)).toEqual([1, 1, 1, 2]);
    await precomputeScores({ sql });
    expect(await rowsOf(gone)).toEqual([0, 0, 0, 0]);
    expect(await rowsOf(halfGone)).toEqual([0, 0, 0, 0]);
    expect(await rowsOf(liesa)).toEqual(before);
  });
});
