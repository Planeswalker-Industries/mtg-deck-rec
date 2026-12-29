import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { aggregateCorpus } from '../src/jobs/aggregate-corpus';
import { collate } from '../src/jobs/collate';
import { fromDatabase } from '../src/jobs/eval-holdout';
import { precomputeCommanders } from '../src/jobs/precompute-commanders';
import { precomputeScores } from '../src/jobs/precompute-scores';
import { connect, fromOneMoment } from '../src/lib/db';
import { IncompleteSourceError, loadEdhrecHeaders, loadEdhrecPages, loadEdhrecRecord } from '../src/lib/serving';

/** What a scores pass may read, and what happens when it may not. `run.mjs` makes the database these write to. */
if (!process.env.DATABASE_URL?.endsWith('/worker_checks')) throw new Error('Run these with `yarn workspace @mtg/worker test:db`.');

const sql = connect();
afterAll(() => sql.end({ timeout: 5 }));

const LIESA = 'Liesa, Forgotten Archangel';
const THRASIOS = 'Thrasios, Triton Hero';
const SOL_RING = 'Sol Ring';
const SWAMP = 'Swamp';

const idOf = async (name: string): Promise<number> => {
  const [card] = await sql<{ id: number }[]>`select id from public.cards where name = ${name}`;
  if (!card) throw new Error(`the fixture has no ${name}`);
  return card.id;
};
const succeeded = (job: string) => sql`
  insert into public.sync_runs (job, status, worker_id, finished_at) values (${job}::public.sync_job, 'succeeded', 'test', now())
`;
const page = async (slug: string, name: string, cards: readonly string[]) => {
  await sql`insert into edhrec.commanders (slug, names, deck_count, fetched_at) values (${slug}, ${[name]}, 100, now())`;
  for (const [i, card] of cards.entries())
    await sql`insert into edhrec.commander_cards (slug, name, decks_with, potential_decks, synergy) values (${slug}, ${card}, ${50 - i}, 100, 0.1)`;
};
const deck = async (id: string, commander: string, cards: readonly string[]) => {
  const ids = await Promise.all(cards.map(idOf));
  await sql`
    insert into corpus.decks (source, source_deck_id, commander_card_ids, color_identity, card_ids, basic_lands, updated_month, content_hash)
    values ('archidekt', ${id}, ${[await idOf(commander)]}, 31, ${ids}, 30, '2026-12-01', ${Buffer.from(id)})
  `;
};
const queue = () => sql<{ needs_stats: boolean }[]>`select needs_stats from corpus.dirty_commanders`;
const recordOf = async () => (await sql`select pages, listings from corpus.collate_state where source = 'edhrec'`)[0];
const lastRun = async (job: string) =>
  (await sql<{ status: string }[]>`select status from public.sync_runs where job = ${job}::public.sync_job order by id desc limit 1`)[0]
    ?.status;

beforeEach(async () => {
  await sql`
    truncate corpus.decks, corpus.dirty_commanders, corpus.edhrec_commanders, corpus.edhrec_commander_cards, corpus.collate_state,
      edhrec.commanders, edhrec.commander_cards, archidekt.decks, public.sync_runs, public.commander_card_scores, public.commander_sets,
      public.commander_pair_pool, public.commander_card_priors, public.partner_card_totals, public.search_index_queue
      restart identity cascade
  `;
  await sql`delete from public.commander_keys`;
  await sql`update public.app_config set value = value || '{"edhrecPriorCap": 100}' where key = 'corpus'`;
  await succeeded('scryfall_catalog');
  await page('liesa', LIESA, [SOL_RING, THRASIOS]);
  await page('thrasios', THRASIOS, ['A Card Nobody Printed']);
  await succeeded('edhrec_pages');
});

describe('the record of what a collation wrote', () => {
  it('is written with the pages, and vouches for them', async () => {
    await collate({ only: ['edhrec'] });
    expect(await recordOf()).toEqual({ pages: 2, listings: 2 });
    expect(await loadEdhrecRecord(sql)).toMatchObject({ wrote: { pages: 2, listings: 2 }, holds: { pages: 2, listings: 2 } });
  });

  it('is not written without them, nor they without it', async () => {
    await sql.unsafe(`
      create function public.refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$;
      create trigger refuse before insert or update on corpus.collate_state for each row execute function public.refuse();
    `);
    try {
      await expect(collate({ only: ['edhrec'] })).rejects.toThrow('refused');
    } finally {
      await sql.unsafe('drop trigger refuse on corpus.collate_state; drop function public.refuse()');
    }
    expect(await loadEdhrecRecord(sql)).toEqual({ fetchRunId: null, wrote: null, holds: { pages: 0, listings: 0 } });
  });

  it('missing, stops the scores until a collation has written the pages again', async () => {
    await collate({ only: ['edhrec'] });
    await sql`update corpus.collate_state set pages = null, listings = null where source = 'edhrec'`;
    await expect(precomputeScores({ sql })).rejects.toThrow(/no record/);
    await collate();
    expect(await recordOf()).toEqual({ pages: 2, listings: 2 });
    expect((await precomputeScores({ sql })).status).toBe('succeeded');
  });

  it('at odds with the tables, has the pages written again without --force, once no fetch is under way', async () => {
    await collate({ only: ['edhrec'] });
    await sql`delete from corpus.edhrec_commander_cards where card_id = ${await idOf(SOL_RING)}`;
    await sql`insert into public.sync_runs (job, status, worker_id, heartbeat_at) values ('edhrec_pages', 'running', 'test', now())`;
    await collate({ only: ['edhrec'] });
    expect((await loadEdhrecRecord(sql)).holds.listings).toBe(1);
    await sql`update public.sync_runs set status = 'abandoned', finished_at = now() where status = 'running'`;
    await collate({ only: ['edhrec'] });
    expect((await loadEdhrecRecord(sql)).holds.listings).toBe(2);
  });
});

describe('a scores pass over an incomplete source', () => {
  beforeEach(async () => {
    await collate({ only: ['edhrec'] });
    await deck('one', LIESA, [SOL_RING]);
    await precomputeCommanders(sql);
    await deck('two', LIESA, [SOL_RING]);
    await sql`delete from corpus.edhrec_commander_cards where card_id = ${await idOf(SOL_RING)}`;
  });
  const scores = () => sql`select * from public.commander_card_scores order by commander_1, commander_2, card_id`;

  it('writes nothing, says so, and keeps the commander queued until it is whole', async () => {
    const before = await scores();
    expect(before.length).toBeGreaterThan(0);
    await expect(precomputeCommanders(sql)).rejects.toBeInstanceOf(IncompleteSourceError);
    expect(await scores()).toEqual(before);
    expect(await lastRun('precompute_scores')).toBe('failed');
    expect(await queue()).toEqual([{ needs_stats: true }]);
    await collate({ only: ['edhrec'] });
    await precomputeCommanders(sql);
    expect(await queue()).toEqual([]);
    expect(await scores()).not.toEqual(before);
  });

  it('is refused by force too: a full rescore and a full rebuild', async () => {
    const before = await scores();
    await expect(precomputeScores({ sql, force: true })).rejects.toBeInstanceOf(IncompleteSourceError);
    await expect(aggregateCorpus({ force: true })).rejects.toBeInstanceOf(IncompleteSourceError);
    expect(await scores()).toEqual(before);
    expect(await queue()).toHaveLength(1);
  });
});

it('a page that lists no card we know makes no commander set, in a full pass and a partial one', async () => {
  await collate({ only: ['edhrec'] });
  const thrasios = await idOf(THRASIOS);
  await precomputeScores({ sql });
  await precomputeScores({ sql, commanderIds: [thrasios] });
  const sets = await sql<{ commander_1: number }[]>`select commander_1 from public.commander_sets`;
  expect(sets.map((s) => s.commander_1)).toEqual([await idOf(LIESA)]);
});

describe('a crawled deck gone from raw', () => {
  const held = async () => (await sql`select 1 from corpus.decks where source_deck_id = 'gone'`).length === 1;
  beforeEach(async () => {
    await sql`
      insert into archidekt.decks (source_deck_id, commanders, card_oracle_ids, quantities, deck_size, content_hash, listed_updated_at, last_updated_at, fetched_at)
      select 'other', array[oracle_id], array[oracle_id], array[1], 1, 'x', now(), now(), now() - interval '3 days' from public.cards where name = ${SOL_RING}
    `;
    await collate({ only: ['archidekt'] });
    await deck('gone', LIESA, [SOL_RING]);
  });

  it('waits for the daily look, whatever the catalog does, and leaves then with no new deck to prompt it', async () => {
    await succeeded('scryfall_catalog');
    await collate({ only: ['archidekt'] });
    expect(await held()).toBe(true);
    await sql`update corpus.collate_state set removals_checked_at = now() - interval '25 hours' where source = 'archidekt'`;
    await collate({ only: ['archidekt'] });
    expect(await held()).toBe(false);
    const [state] = await sql<
      { fresh: boolean }[]
    >`select removals_checked_at > now() - interval '1 minute' as fresh from corpus.collate_state where source = 'archidekt'`;
    expect(state?.fresh).toBe(true);
  });

  it('leaves at once when forced', async () => {
    await collate({ only: ['archidekt'], force: true });
    expect(await held()).toBe(false);
  });
});

describe('reads from one moment', () => {
  it('a pass keeps the pages it began with while a newer fetch is collated', async () => {
    await collate({ only: ['edhrec'] });
    const liesa = `${await idOf(LIESA)}:0`;
    const seen = await fromOneMoment(sql, async (db) => {
      const { headers } = await loadEdhrecHeaders(db);
      await sql`update edhrec.commander_cards set decks_with = 1 where slug = 'liesa'`;
      await succeeded('edhrec_pages');
      await collate({ only: ['edhrec'] });
      return (await loadEdhrecPages(db, headers, [liesa])).get(liesa)?.listings.get(await idOf(SOL_RING))?.rate;
    });
    expect(seen).toBe(0.5);
    const { headers } = await loadEdhrecHeaders(sql);
    expect((await loadEdhrecPages(sql, headers)).get(liesa)?.listings.get(await idOf(SOL_RING))?.rate).toBe(0.01);
  });

  it('the holdout evaluation grades the decks and pages of the moment it began, and refuses incomplete pages', async () => {
    await collate({ only: ['edhrec'] });
    await deck('one', LIESA, [SOL_RING, SWAMP]);
    const writer = await sql.reserve();
    await writer`begin`;
    await writer`lock table corpus.decks in access exclusive mode`;
    const reading = fromDatabase(sql);
    // It has read the pages and waits for the decks: what commits now must not reach it.
    for (;;) {
      const [row] = await writer<
        { waiting: boolean }[]
      >`select exists (select 1 from pg_locks where not granted and relation = 'corpus.decks'::regclass) as waiting`;
      if (row?.waiting) break;
    }
    await writer`delete from corpus.decks`;
    await writer`commit`;
    writer.release();
    expect((await reading).data.decks).toHaveLength(1);

    await sql`delete from corpus.edhrec_commander_cards`;
    await expect(fromDatabase(sql)).rejects.toBeInstanceOf(IncompleteSourceError);
  });
});
