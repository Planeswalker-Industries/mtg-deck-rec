import { describe, expect, it } from 'vitest';
import type { CorpusEvidence } from '../contract';
import type { BracketLimitUse } from '../formats/commander/bracket';
import { statChanges } from './change';
import type { CoverageChange } from './coverage';
import { withinTolerance, type DeckStatsReport, type StatLine } from './deck-tally';
import {
  bracketImpact,
  comparablePlayRates,
  coverageWords,
  impactLine,
  manaValueChange,
  popularityText,
  priceDifference,
  statsNote,
  statsUnchanged,
  type ImpactData,
} from './impact';
import { UNCLEAR_SWEEPER, type Sweeper } from './sweepers';

const evidence = (over: Partial<CorpusEvidence> = {}): CorpusEvidence => ({
  scope: 'commander',
  decksWith: 4,
  commanderDeckCount: 89,
  inclusionRate: 4 / 89,
  synergy: 0,
  limited: false,
  ...over,
});

const line = (key: string, value: number, target: number, over: Partial<StatLine> = {}): StatLine => {
  const ok = over.ok ?? withinTolerance(value, target);
  return { key, group: 'roles', label: key, value, target, ok, state: ok ? 'ok' : 'off', start: value, ...over };
};

interface Grade {
  stats?: StatLine[];
  bracket?: 'under' | 'ok' | 'over';
  limits?: BracketLimitUse[];
  okCount?: number;
  total?: number;
}
/** A report with only what the impact words read set with care. */
const report = ({ stats = [], bracket = 'ok', limits = [], okCount = 17, total = 17 }: Grade = {}): DeckStatsReport => ({
  label: 'Typical decks',
  tournamentTargets: false,
  stats,
  curve: { ok: true, state: 'ok', bars: [], cardsOff: 0 },
  bracket: { state: bracket, ok: bracket !== 'over', under: bracket === 'under', estimate: 3, chosen: 4, combos: [], limits },
  okCount,
  total,
  level: 'ok',
  mana: { hardToCast: [], byTurn: [], deck: { main: [], commanders: [], deckColours: '' } },
});

const data = (before: Grade, after: Grade, coverage: CoverageChange[] | null = []): ImpactData => {
  const [was, will] = [report(before), report(after)];
  return { before: was, after: will, changes: statChanges(was, will), coverage };
};
const changers = (count: number, limit = 3): BracketLimitUse => ({ key: 'gameChangers', label: 'Game Changers', count, limit });
const lostWipe: CoverageChange = { key: 'broad', from: 1, to: 0, lostLast: true, gainedFirst: false };

describe('popularityText', () => {
  it('counts the commander’s decks', () => {
    expect(popularityText(evidence(), 'Gwen Stacy')).toBe('In 4 of 89 Gwen Stacy decks');
    expect(popularityText(evidence({ decksWith: 1, commanderDeckCount: 1 }), 'Gwen Stacy')).toBe('In 1 of 1 Gwen Stacy deck');
    expect(popularityText(evidence(), null)).toBe('In 4 of 89 decks with this commander');
  });

  it('gives a pooled count as an estimate, with no deck counts', () => {
    const text = popularityText(evidence({ pooled: true, decksWith: 4.3, commanderDeckCount: 89.6, inclusionRate: 0.048 }), 'Thrasios');
    expect(text).toBe('In about 5% of Thrasios decks, partner decks included');
  });

  it('names the decks that could play the card, not the commander’s or the deck’s colours', () => {
    expect(popularityText(evidence({ scope: 'colors', inclusionRate: 0.03 }), 'Gwen Stacy')).toBe('In 3% of decks that could play it');
    expect(popularityText(evidence({ scope: 'colors', inclusionRate: 0.001 }), 'Gwen Stacy')).toBe(
      'In under 1% of decks that could play it',
    );
  });

  it('says when there is too little to go on', () => {
    expect(popularityText(evidence({ limited: true }), 'Gwen Stacy')).toBe('Limited data');
    expect(popularityText(evidence({ limited: true, scope: 'colors' }), null)).toBe('Limited data');
    expect(popularityText(null, 'Gwen Stacy')).toBe('No play data');
    expect(popularityText(evidence({ commanderDeckCount: 0 }), 'Gwen Stacy')).toBe('No play data');
  });
});

describe('comparablePlayRates', () => {
  it('compares two rates counted over the same commander’s decks', () => {
    expect(comparablePlayRates(evidence(), evidence({ decksWith: 40 }))).toBe(true);
    expect(comparablePlayRates(evidence({ pooled: true }), evidence({ pooled: true }))).toBe(true);
    expect(comparablePlayRates(evidence({ pooled: false }), evidence())).toBe(true);
  });

  it('never compares rates counted over different decks, or too few', () => {
    expect(comparablePlayRates(evidence(), evidence({ scope: 'colors' }))).toBe(false);
    expect(comparablePlayRates(evidence({ scope: 'colors' }), evidence({ scope: 'colors' }))).toBe(false);
    expect(comparablePlayRates(evidence({ pooled: true }), evidence())).toBe(false);
    expect(comparablePlayRates(evidence({ limited: true }), evidence())).toBe(false);
    expect(comparablePlayRates(evidence(), evidence({ limited: true }))).toBe(false);
    expect(comparablePlayRates(null, evidence())).toBe(false);
    expect(comparablePlayRates(evidence(), null)).toBe(false);
  });
});

describe('manaValueChange', () => {
  const card = (manaValue: number, typeLine = 'Sorcery') => ({ manaValue, typeLine });

  it('gives two different mana values', () => {
    expect(manaValueChange(card(9), card(8))).toEqual({ from: 9, to: 8 });
  });

  it('is left out when equal or when either card is a land', () => {
    expect(manaValueChange(card(3), card(3))).toBeNull();
    expect(manaValueChange(card(0, 'Land'), card(2))).toBeNull();
    expect(manaValueChange(card(2), card(0, 'Basic Land — Swamp'))).toBeNull();
    // A land on the back only is still cast from the front.
    expect(manaValueChange(card(5, 'Sorcery // Land'), card(2))).toEqual({ from: 5, to: 2 });
  });
});

describe('priceDifference', () => {
  it('compares to the cent', () => {
    expect(priceDifference(0.1, 0.3)).toEqual({ usd: 0.2, direction: 'more' });
    expect(priceDifference(5, 4.25)).toEqual({ usd: 0.75, direction: 'less' });
    expect(priceDifference(2, 2)).toEqual({ usd: 0, direction: 'same' });
  });

  it('is unknown, not zero, when a price is missing', () => {
    expect(priceDifference(undefined, 2)).toBeNull();
    expect(priceDifference(2, undefined)).toBeNull();
    expect(priceDifference(undefined, undefined)).toBeNull();
  });
});

describe('bracketImpact', () => {
  const stands = (before: Grade, after: Grade) => bracketImpact(report(before).bracket, report(after).bracket);

  it.each<['under' | 'ok' | 'over', 'under' | 'ok' | 'over', string, string]>([
    ['ok', 'ok', 'Bracket 4 kept', 'neutral'],
    ['ok', 'over', 'Goes over bracket 4', 'violation'],
    ['ok', 'under', 'Drops under bracket 4', 'further'],
    ['over', 'ok', 'Back within bracket 4', 'restored'],
    ['over', 'over', 'Still over bracket 4', 'neutral'],
    ['under', 'ok', 'Now fits bracket 4', 'restored'],
    ['under', 'under', 'Still under bracket 4', 'neutral'],
  ])('reads %s to %s', (before, after, text, meaning) => {
    expect(stands({ bracket: before }, { bracket: after })).toMatchObject({ text, meaning, state: after });
  });

  it('names the limit a deck already over would break as well', () => {
    const fast = (count: number): BracketLimitUse => ({ key: 'fastMana', label: 'Fast Mana', count, limit: 0 });
    const impact = stands({ bracket: 'over', limits: [changers(4), fast(0)] }, { bracket: 'over', limits: [changers(4), fast(1)] });
    expect(impact).toMatchObject({ text: 'Still over bracket 4', meaning: 'violation' });
    expect(impact.limits).toEqual([{ key: 'fastMana', meaning: 'violation', text: 'Breaks another limit: Fast Mana 1 of 0' }]);
  });

  it('follows a broken limit’s count both ways', () => {
    const over = (count: number) => ({ bracket: 'over' as const, limits: [changers(count)] });
    expect(stands(over(4), over(5))).toMatchObject({ meaning: 'further' });
    expect(stands(over(5), over(4))).toMatchObject({ meaning: 'closer' });
  });

  it('lists the broken limits of a deck that would go over', () => {
    const impact = stands({ limits: [changers(3)] }, { bracket: 'over', limits: [changers(4)] });
    expect(impact.limits).toEqual([{ key: 'gameChangers', meaning: 'violation', text: 'Game Changers 4 of 3' }]);
  });

  it('counts a limit whose row went with its last card as mended', () => {
    const denial: BracketLimitUse = { key: 'massLandDenial', label: 'Mass land denial', count: 1, limit: 0 };
    const impact = stands({ bracket: 'over', limits: [changers(4), denial] }, { bracket: 'over', limits: [changers(4)] });
    expect(impact.limits.map((l) => l.text)).toEqual(['Back within a limit: Mass land denial 0 of 0']);
  });
});

describe('coverageWords', () => {
  it('speaks only for the last one lost and the first one gained', () => {
    expect(coverageWords(lostWipe)).toBe('This removes your last board wipe.');
    expect(coverageWords({ key: 'targetedRemoval', from: 0, to: 1, lostLast: false, gainedFirst: true })).toBe(
      'Your first targeted removal card.',
    );
    expect(coverageWords({ key: 'broad', from: 2, to: 1, lostLast: false, gainedFirst: false })).toBeNull();
  });

  it('names the kind that goes, and the job where there is no kind to name', () => {
    const lost = (key: CoverageChange['key']) => coverageWords({ ...lostWipe, key });
    expect(lost('damage')).toBe('This removes your last damage-based sweeper.');
    expect(lost('bounce')).toBe('This removes your last mass bounce card.');
    expect(lost('selective')).toBe('This removes your last selective wipe.');
    expect(lost('massRemoval')).toBe('This removes your last mass removal card.');
    const first = (key: CoverageChange['key']) => coverageWords({ key, from: 0, to: 1, lostLast: false, gainedFirst: true });
    expect(first('broad')).toBe('Your first board wipe.');
    expect(first('damage')).toBe('Your first mass removal card.');
  });

  it('says what stays when the last board wipe goes and other mass removal does not', () => {
    const damage = (amount: number | 'variable', shrinks: 'both' | null = null, upTo = false): Sweeper => ({
      ...UNCLEAR_SWEEPER,
      kind: 'damage',
      magnitude: { amount, upTo },
      shrinks,
    });
    const stays = (count: number, only: Sweeper | null) => coverageWords({ ...lostWipe, stays: { count, only } });
    expect(stays(1, damage(1))).toBe("You'll have only a 1-damage sweeper left.");
    expect(stays(1, damage(8))).toBe("You'll have only an 8-damage sweeper left.");
    expect(stays(1, damage(4, 'both'))).toBe("You'll have only a -4/-4 sweeper left.");
    for (const other of [damage('variable'), damage(3, null, true), UNCLEAR_SWEEPER]) {
      expect(stays(1, other)).toBe('This removes your last board wipe. 1 other mass removal card stays.');
    }
    expect(stays(2, null)).toBe('This removes your last board wipe. 2 other mass removal cards stay.');
  });
});

describe('the phone bar when the last board wipe goes', () => {
  it('leads with what is left', () => {
    const only: Sweeper = { ...UNCLEAR_SWEEPER, kind: 'damage', magnitude: { amount: 1, upTo: false } };
    const coverage: CoverageChange[] = [{ ...lostWipe, stays: { count: 1, only } }];
    expect(impactLine({ before: null, after: null, changes: [], coverage })).toMatchObject({
      text: 'Only a 1-damage sweeper left',
      full: "If you swap: you'll have only a 1-damage sweeper left.",
    });
    expect(
      impactLine({ before: null, after: null, changes: [], coverage: [{ ...lostWipe, stays: { count: 3, only: null } }] }),
    ).toMatchObject({
      text: 'Removes your last board wipe',
      full: 'If you swap: this removes your last board wipe. 3 other mass removal cards stay.',
    });
  });
});

describe('statsUnchanged', () => {
  it('is true only when nothing moves', () => {
    expect(statsUnchanged(data({}, {}))).toBe(true);
    // Coverage not loaded: the swap may take the last board wipe, so nothing is known to stand still.
    expect(statsUnchanged(data({}, {}, null))).toBe(false);
    expect(statsUnchanged(data({}, {}, [lostWipe]))).toBe(false);
    expect(statsUnchanged(data({ stats: [line('ramp', 10, 10)] }, { stats: [line('ramp', 11, 10)] }))).toBe(false);
    expect(statsUnchanged(data({ okCount: 17 }, { okCount: 16 }))).toBe(false);
  });
});

describe('impactLine', () => {
  const ramp = (value: number) => line('ramp', value, 10, { label: 'Ramp' });
  const draw = (value: number) => line('draw', value, 10, { label: 'Card advantage' });
  const text = (before: Grade, after: Grade, coverage?: CoverageChange[] | null) => impactLine(data(before, after, coverage)).text;

  it('puts a broken bracket before everything', () => {
    const picked = impactLine(data({ stats: [ramp(8)] }, { stats: [ramp(7)], bracket: 'over' }, [lostWipe]));
    expect(picked).toMatchObject({ text: 'Goes over bracket 4', meaning: 'violation' });
    expect(picked.full).toBe('If you swap: Goes over bracket 4.');
  });

  it('says a deck already over would break another limit', () => {
    const over = (count: number) => ({ bracket: 'over' as const, limits: [changers(count)] });
    expect(impactLine(data(over(3), over(4)))).toMatchObject({
      text: 'Breaks another bracket limit',
      full: 'If you swap: Breaks another limit: Game Changers 4 of 3.',
    });
    expect(text(over(5), over(4))).toBe('Closer to bracket 4');
  });

  it('then a line falling below its range, then a lost coverage, then one rising above', () => {
    const before = { stats: [draw(12), ramp(8)] };
    const after = { stats: [draw(13), ramp(7)] };
    expect(impactLine(data(before, after, [lostWipe]))).toMatchObject({
      text: 'Ramp 8 → 7, below range',
      full: 'If you swap: Ramp 8 to 7, below the target range.',
      meaning: 'below',
      direction: 'down',
    });
    expect(text({ stats: [draw(12)] }, { stats: [draw(13)] }, [lostWipe])).toBe('Removes your last board wipe');
    expect(text({ stats: [draw(12)] }, { stats: [draw(13)] })).toBe('Card advantage 12 → 13, above range');
  });

  it('then a line back in range before one that is only closer', () => {
    expect(text({ stats: [draw(5), ramp(7)] }, { stats: [draw(6), ramp(8)] })).toBe('Ramp 7 → 8, back in range');
    expect(text({ stats: [draw(5)] }, { stats: [draw(6)] })).toBe('Card advantage 5 → 6, closer');
  });

  it('gives the score when nothing else is worth saying', () => {
    expect(text({ okCount: 17 }, { okCount: 16 })).toBe('17 of 17 checks → 16 of 17');
    expect(text({ stats: [ramp(10)] }, { stats: [ramp(11)] })).toBe('Still 17 of 17 checks passed');
    expect(text({}, {})).toBe('No change to your stats');
  });
});

describe('coverage that is not loaded', () => {
  it('claims only that the checks stay the same', () => {
    expect(statsNote(data({}, {}))).toBe('Your deck stats stay the same.');
    expect(statsNote(data({}, {}, null))).toBe('The checks stay the same.');
    expect(impactLine(data({}, {}, null))).toMatchObject({
      text: 'Still 17 of 17 checks passed',
      full: 'If you swap: still 17 of 17 checks passed.',
    });
  });

  it('says nothing about standing still when something moves', () => {
    expect(statsNote(data({ okCount: 17 }, { okCount: 16 }, null))).toBeNull();
    expect(statsNote(data({}, {}, [lostWipe]))).toBeNull();
    expect(statsNote(data({ stats: [line('ramp', 10, 10)] }, { stats: [line('ramp', 11, 10)] }, null))).toBeNull();
  });
});

describe('a deck with no stat targets', () => {
  const none = (coverage: CoverageChange[] | null) => ({ before: null, after: null, changes: [], coverage });

  it('still says the last board wipe goes', () => {
    expect(impactLine(none([lostWipe]))).toEqual({
      meaning: 'further',
      direction: 'down',
      text: 'Removes your last board wipe',
      full: 'If you swap: this removes your last board wipe.',
    });
    // The coverage row says it in the panel, so no note is needed beside it.
    expect(statsNote(none([lostWipe]))).toBeNull();
  });

  it('otherwise says there is nothing to compare', () => {
    const twoToOne: CoverageChange = { ...lostWipe, from: 2, to: 1, lostLast: false };
    for (const coverage of [null, [], [twoToOne]]) expect(impactLine(none(coverage)).text).toBe('No deck stats to compare');
    expect(statsNote(none(null))).toBe('There are no deck stats to compare.');
    expect(statsNote(none([]))).toBe('There are no deck stats to compare.');
    expect(statsNote(none([twoToOne]))).toBeNull();
  });
});
