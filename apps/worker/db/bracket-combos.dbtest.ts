import { deckBracket, type BracketRules } from '@mtg/core/commander';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { loadBracketData, type BracketData } from '../src/lib/bracket-data';
import { connect } from '../src/lib/db';

/** What a stats pass may leave out of the combos it reads. `run.mjs` makes the database this writes to. */
if (!process.env.DATABASE_URL?.endsWith('/worker_checks')) throw new Error('Run these with `yarn workspace @mtg/worker test:db`.');

const sql = connect();
/** The rules as the migrations seed them, for the files after this one. */
let seeded: { value: { extraTurnLoopResults: string[] } } | undefined;
beforeAll(async () => {
  [seeded] = await sql`select value from public.app_config where key = 'brackets'`;
});
afterAll(async () => {
  await sql`update public.app_config set value = ${sql.json(seeded!.value)} where key = 'brackets'`;
  await sql`truncate corpus.spellbook_combos`;
  await sql.end({ timeout: 5 });
});

const LOOP = 'Infinite turns';
/** Every kind of combo there is to the rules: each label, one to three pieces, with a card to match by hand or not, and what it does. */
const COMBOS = [1, 2, 3, 4, 5]
  .flatMap((label) =>
    [1, 2, 3].flatMap((pieces) =>
      [[], ['a sacrifice outlet']].flatMap((templates) =>
        [
          { results: [], contextual: [] },
          { results: ['Infinite mana'], contextual: ['Near-infinite damage'] },
          { results: ['Infinite mana', LOOP], contextual: [] },
          { results: [], contextual: [LOOP] },
        ].map((does) => ({ label, pieces, templates, ...does })),
      ),
    ),
  )
  .map((combo, n) => ({ ...combo, id: `combo-${n}`, cards: Array.from({ length: combo.pieces }, (_, i) => 1000 + n * 10 + i) }));

/** Every setting a combo's bracket turns on: from which bracket two-card combos and extra-turn loops are allowed. */
const settings = (rules: BracketRules): BracketRules[] =>
  [undefined, 1, 2, 3, 4, 5].flatMap((twoCardComboFromBracket) =>
    [1, 2, 3, 4, 5].map((extraTurnLoopFromBracket) => ({ ...rules, twoCardComboFromBracket, extraTurnLoopFromBracket })),
  );

const loopsAre = (loops: string[]) => sql`
  update public.app_config set value = jsonb_set(value, '{extraTurnLoopResults}', ${sql.json(loops)}) where key = 'brackets'
`;
const estimate = (combo: (typeof COMBOS)[number], data: BracketData, rules = data.rules) =>
  deckBracket(combo.cards, [], data.combosByCard, () => false, data.cards, rules);

beforeAll(async () => {
  await sql`truncate corpus.spellbook_combos`;
  for (const c of COMBOS)
    await sql`
      insert into corpus.spellbook_combos (variant_id, card_ids, template_names, results, contextual_results, min_bracket, color_identity, mana_value_needed)
      values (${c.id}, ${c.cards}, ${c.templates}, ${c.results}, ${c.contextual}, ${c.label}, 0, 0)
    `;
});

it.each([[[LOOP]], [[]], [['Infinite mana', LOOP]]])('no estimate turns on a combo it leaves out, with %j as the loops', async (loops) => {
  await loopsAre(loops);
  const [all, some] = [await loadBracketData(sql), await loadBracketData(sql, { estimatesOnly: true })];
  expect(some.combosByCard.size).toBeLessThan(all.combosByCard.size);
  const seen = new Set<number>();
  for (const rules of settings(all.rules)) {
    for (const c of COMBOS) {
      expect(
        estimate(c, some, rules),
        JSON.stringify({ ...c, rules: [rules.twoCardComboFromBracket, rules.extraTurnLoopFromBracket] }),
      ).toBe(estimate(c, all, rules));
      seen.add(estimate(c, all, rules));
    }
  }
  expect([...seen].sort()).toEqual([2, 3, 4, 5]);
});

it('a combo of a card that leads decks and two more is read, since its commander can raise it', async () => {
  await loopsAre([LOOP]);
  const [commander] = await sql<{ id: number }[]>`select id from public.cards where can_be_commander order by id limit 1`;
  const combo = (id: string, cards: number[], setup = false) => sql`
    insert into corpus.spellbook_combos (variant_id, card_ids, results, min_bracket, color_identity, mana_value_needed, notable_setup)
    values (${id}, ${cards}, ${['Infinite mana']}, 1, 0, 0, ${setup})
  `;
  await sql`delete from public.commander_keys`;
  await sql`insert into public.commander_keys (commander_1, color_identity, slug) values (${commander!.id}, 0, 'leads-decks')`;
  await combo('led', [commander!.id, 9001, 9002]);
  await combo('led-with-setup', [commander!.id, 9003, 9004], true);
  await combo('not-led', [9005, 9006, 9007]);
  const some = await loadBracketData(sql, { estimatesOnly: true });
  const read = (card: number) => (some.combosByCard.get(card) ?? []).map((c) => c.variantId);
  expect([read(9001), read(9003), read(9005)]).toEqual([['led'], [], []]);
  const rules = { ...some.rules, commanderComboFromBracket: 3 };
  const led = (by: number) => deckBracket([commander!.id, 9001, 9002], [by], some.combosByCard, () => false, some.cards, rules);
  expect([led(commander!.id), led(9009)]).toEqual([3, 2]);
  await sql`delete from public.commander_keys`;
  await sql`delete from corpus.spellbook_combos where variant_id in ('led', 'led-with-setup', 'not-led')`;
});

it('rules an admin saves as the combos are read wait for the next pass, whole', async () => {
  await loopsAre([LOOP]);
  const before = await loadBracketData(sql);
  /** The database, with new rules saved the moment before its combos are read. */
  const meanwhile = ((strings: TemplateStringsArray, ...values: never[]) =>
    strings[0]?.includes('select variant_id')
      ? loopsAre([]).then(() => sql(strings, ...values))
      : sql(strings, ...values)) as unknown as typeof sql;
  const during = await loadBracketData(meanwhile, { estimatesOnly: true });
  expect(during.rules).toEqual(before.rules);
  expect(COMBOS.filter((c) => estimate(c, during) !== estimate(c, before))).toEqual([]);
});
