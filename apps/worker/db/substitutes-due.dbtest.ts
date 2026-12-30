import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dueLists, precomputeSubstitutes } from '../src/jobs/precompute-substitutes';
import { connect } from '../src/lib/db';

/** Which substitute lists a pass rebuilds. `run.mjs` makes the database these write to. */
if (!process.env.DATABASE_URL?.endsWith('/worker_checks')) throw new Error('Run these with `yarn workspace @mtg/worker test:db`.');

const sql = connect();
afterAll(() => sql.end({ timeout: 5 }));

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
