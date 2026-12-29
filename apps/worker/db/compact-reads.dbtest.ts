import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dueLists, precomputeSubstitutes } from '../src/jobs/precompute-substitutes';
import { connect, reserve } from '../src/lib/db';
import { loadKeyRows, type KeyRows } from '../src/lib/serving';

/** Reads that Postgres groups or compares before it answers. `run.mjs` makes the database these write to. */
if (!process.env.DATABASE_URL?.endsWith('/worker_checks')) throw new Error('Run these with `yarn workspace @mtg/worker test:db`.');

const sql = connect();
afterAll(() => sql.end({ timeout: 5 }));

describe('the stats rows of a few keys', () => {
  it('are the ones a read of every key gives, whatever a row lacks', async () => {
    await sql`delete from public.commander_keys`;
    await sql`insert into public.commander_keys (commander_1, slug, color_identity) values (27, 'liesa', 5), (28, 'atraxa', 23), (37, 'krenko', 8)`;
    const ids = (await sql<{ id: number }[]>`select id from public.commander_keys order by commander_1`).map((r) => r.id);
    const [liesa, atraxa, krenko] = ids as [number, number, number];
    // Written in no order of their own. No band counts yet, a row from before the cEDH group (three of them), and one with a hole.
    for (const [key, card, eligible, bands] of [
      [liesa, 3, 38, '{4,2,0}'],
      [liesa, 1, 40, '{5,3,1,2}'],
      [liesa, 2, null, null],
      [atraxa, 1, 90, '{9,NULL,1,0}'],
      [krenko, 1, 12, '{1,1,1,1}'],
    ] as const)
      await sql`
        insert into public.commander_card_stats (commander_key_id, card_id, decks_with, eligible_decks, inclusion_shrunk, synergy, band_decks_with)
        values (${key}, ${card}, ${card * 3}, ${eligible}, 0.1, 0, ${bands}::int[])
      `;
    const byCard = (rows: Map<number, KeyRows>) =>
      new Map(
        [...rows].map(([key, r]) => {
          const width = r.bands.length / r.cardIds.length;
          const cards = [...r.cardIds].map((id, i) => [id, r.decksWith[i], r.eligible[i], ...r.bands.slice(i * width, (i + 1) * width)]);
          return [key, cards.sort((a, b) => a[0]! - b[0]!)];
        }),
      );
    const every = byCard(await loadKeyRows(sql));
    expect(every.get(liesa)).toEqual([
      [1, 3, 40, 5, 3, 1, 2],
      [2, 6, -1, -1, -1, -1, -1],
      [3, 9, 38, 4, 2, 0, 0],
    ]);
    expect(byCard(await loadKeyRows(sql, [liesa, atraxa]))).toEqual(new Map([liesa, atraxa].map((id) => [id, every.get(id)])));
    expect(await loadKeyRows(sql, [])).toEqual(new Map());

    // By card id in every array, however Postgres comes by the rows: through the key's index, or as they lie in the table.
    const db = await reserve(sql);
    try {
      for (const plan of ['on', 'off']) {
        for (const way of ['indexscan', 'bitmapscan', 'presorted_aggregate']) await db.unsafe(`set enable_${way} = ${plan}`);
        const rows = (await loadKeyRows(db, [liesa])).get(liesa)!;
        expect([rows.cardIds, rows.decksWith, rows.eligible, rows.bands].map((counts) => [...counts])).toEqual([
          [1, 2, 3],
          [3, 6, 9],
          [40, -1, 38],
          [5, 3, 1, 2, -1, -1, -1, -1, 4, 2, 0, 0],
        ]);
      }
    } finally {
      await db.unsafe('reset all');
      db.release();
    }
  });
});

describe('the substitute lists that are due', () => {
  const DEPTHS = { substitutesDepth: 50 };
  const due = async (rebuildDays = 60, full = false) => {
    const lists = await dueLists(sql, { depths: DEPTHS, rebuildDays, full });
    return { due: lists.due.map((d) => d.id), gone: lists.gone };
  };
  beforeAll(async () => {
    await sql`update public.app_config set value = value || ${sql.json({ ...DEPTHS })} where key = 'precompute'`;
    await sql`insert into public.app_config (key, value) values ('precompute', ${sql.json({ ...DEPTHS })}) on conflict (key) do nothing`;
  });

  it('are all of them at first, and none once a pass has built them', async () => {
    const [cards] = await sql<{ n: number }[]>`select count(*)::int as n from public.cards where deleted_at is null`;
    expect((await due()).due).toHaveLength(cards!.n);
    expect(await precomputeSubstitutes(sql)).toMatchObject({ status: 'succeeded', done: cards!.n, remaining: 0 });
    expect(await due()).toEqual({ due: [], gone: [] });
    expect(await precomputeSubstitutes(sql)).toMatchObject({ status: 'nothing_to_do' });
    expect((await due(60, true)).due).toHaveLength(cards!.n);
  });

  it('are the new, changed and cleared cards, then the oldest past their days; a deleted card is gone', async () => {
    await sql`update public.substitute_targets set built_at = now() - make_interval(days => card_id) where card_id in (70, 75, 65)`;
    await sql`update public.cards set mana_value = mana_value + 1 where id = 9`;
    await sql`update public.substitute_targets set tags_hash = '' where card_id = 12`;
    await sql`delete from public.substitute_targets where card_id = 20`;
    await sql`update public.cards set deleted_at = now() where id = 30`;
    expect(await due()).toEqual({ due: [9, 12, 20, 75, 70, 65], gone: [30] });
    expect(await due(72)).toEqual({ due: [9, 12, 20, 75], gone: [30] });
    expect(await precomputeSubstitutes(sql)).toMatchObject({ status: 'succeeded', done: 6 });
    expect(await due()).toEqual({ due: [], gone: [] });
    await sql`update public.cards set deleted_at = null where id = 30`;
    expect(await due()).toEqual({ due: [30], gone: [] });
  });
});
