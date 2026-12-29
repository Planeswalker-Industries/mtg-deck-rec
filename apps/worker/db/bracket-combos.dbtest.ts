import { deckBracket, type BracketRules } from '@mtg/core/commander';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { loadBracketData } from '../src/lib/bracket-data';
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

it.each([[[LOOP]], [[]], [['Infinite mana', LOOP]]])('no estimate turns on a combo it leaves out, with %j as the loops', async (loops) => {
  await sql`truncate corpus.spellbook_combos`;
  for (const c of COMBOS)
    await sql`
      insert into corpus.spellbook_combos (variant_id, card_ids, template_names, results, contextual_results, min_bracket, color_identity, mana_value_needed)
      values (${c.id}, ${c.cards}, ${c.templates}, ${c.results}, ${c.contextual}, ${c.label}, 0, 0)
    `;
  await sql`update public.app_config set value = jsonb_set(value, '{extraTurnLoopResults}', ${sql.json(loops)}) where key = 'brackets'`;

  const [all, some] = [await loadBracketData(sql), await loadBracketData(sql, { estimatesOnly: true })];
  expect(some.combosByCard.size).toBeLessThan(all.combosByCard.size);
  const seen = new Set<number>();
  for (const rules of settings(all.rules)) {
    for (const c of COMBOS) {
      const estimate = (data: typeof all) => deckBracket(c.cards, [], data.combosByCard, () => false, data.cards, rules);
      expect(estimate(some), JSON.stringify({ ...c, rules: [rules.twoCardComboFromBracket, rules.extraTurnLoopFromBracket] })).toBe(
        estimate(all),
      );
      seen.add(estimate(all));
    }
  }
  expect([...seen].sort()).toEqual([2, 3, 4, 5]);
});
