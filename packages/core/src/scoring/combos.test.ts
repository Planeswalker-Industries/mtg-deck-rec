import { describe, expect, it } from 'vitest';
import type { Bracket } from '../contract';
import type { BracketRules, ComboFacts } from '../formats/commander/bracket';
import { SPELLBOOK_BRACKET_TAGS } from '../parse/commander-spellbook';
import { forbidsCombos, overBracket } from './combos';

const LOOP = 'Infinite turns';
const rulesWith = (twoCardComboFromBracket: number | undefined, extraTurnLoopFromBracket: number) =>
  ({ twoCardComboFromBracket, extraTurnLoopFromBracket, extraTurnLoopResults: [LOOP] }) as unknown as BracketRules;
const combo = (minBracket: number, pieces: number, results: string[]) =>
  ({
    id: 'c',
    pieces: Array.from({ length: pieces }, (_, i) => i + 1),
    templateNames: [],
    results,
    contextualResults: [],
    minBracket,
    missing: null,
  }) as unknown as ComboFacts;

describe('forbidsCombos', () => {
  const labels = Object.values(SPELLBOOK_BRACKET_TAGS).flatMap((tag) => (tag.bracket === null ? [] : [tag.bracket]));
  const combos = labels.flatMap((label) => [2, 3].flatMap((pieces) => [[], [LOOP]].map((results) => combo(label, pieces, results))));

  it.each([
    ['the live rules', rulesWith(4, 4)],
    ['no two-card rule', rulesWith(undefined, 4)],
    ['a two-card rule above every label', rulesWith(5, 4)],
    ['extra-turn loops kept for the top bracket', rulesWith(4, 5)],
    ['rules below the top label', rulesWith(2, 2)],
  ])('is false only where no combo is over the bracket: %s', (_, rules) => {
    for (const bracket of [1, 2, 3, 4, 5] as Bracket[]) {
      expect(forbidsCombos(bracket, rules), `bracket ${bracket}`).toBe(combos.some((c) => overBracket(c, bracket, rules)));
    }
  });
});
