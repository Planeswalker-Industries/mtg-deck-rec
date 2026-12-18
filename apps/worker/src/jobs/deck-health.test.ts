import { describe, expect, it } from 'vitest';
import {
  checkCorrelations,
  HEALTH_CHECKS,
  healthReader,
  holdsUp,
  instantAnswersReader,
  rankCorrelation,
  readsBetter,
  testCheck,
  themeReader,
  THEME_TAG_MAX_CARDS,
  THEME_TAG_MIN_CARDS,
  verdicts,
  type CheckKey,
  type CheckResult,
  type CheckValues,
  type CommanderPairs,
  type HealthData,
  type HealthPair,
} from './deck-health';
import { ANSWER_TAG_IDS } from './eval-build-checklist';
import { DAMAGE_KINDS, type DamageKind } from './eval-precons';

const RESAMPLES = 500;
const SEED = 7;

// The catalog: 3,000 one-mana sorceries, a few answers, a land and a basic Forest.
const SPELLS = 3000;
const FOREST = 9000;
const LAND = 9001;
const KILL = 9101;
const WIPE = 9102;
const COUNTER = 9103;
const FLASH_ANSWER = 9104;
const LAND_ANSWER = 9105;

const ANSWER_TAGS = Object.values(ANSWER_TAG_IDS);
const tagAt = (key: keyof typeof ANSWER_TAG_IDS) => ANSWER_TAGS.indexOf(ANSWER_TAG_IDS[key]);
const RARE = ANSWER_TAGS.length;
const COMMON = RARE + 1;
const TINY = RARE + 2;
const WIDE = RARE + 3;
/** RARE sits on the fewest cards that still make a theme; COMMON on ten times as many. */
const COMMON_CARDS = THEME_TAG_MIN_CARDS * 10;
const COMMON_FROM = 101;
const TINY_FROM = 501;
const TINY_CARDS = THEME_TAG_MIN_CARDS - 1;
const WIDE_CARDS = THEME_TAG_MAX_CARDS + 1;

const range = (from: number, length: number) => Array.from({ length }, (_, i) => from + i);
const card = (id: number, typeLine: string, manaCost: string) => ({
  summary: { id, typeLine, manaCost, manaValue: manaCost === '' ? 0 : 1 },
  colorIdentity: 0,
  legal: true,
  isBasicLand: typeLine.startsWith('Basic'),
});

/** The fixture as the snapshot would hold it; `extra` stands for the play rates and deck counts beside it. */
function fixture(extra: Record<string, unknown> = {}): HealthData {
  const cards = new Map(range(1, SPELLS).map((id) => [id, card(id, 'Sorcery', '{1}')]));
  cards.set(FOREST, card(FOREST, 'Basic Land — Forest', ''));
  cards.set(LAND, card(LAND, 'Land', ''));
  cards.set(KILL, card(KILL, 'Instant', '{1}'));
  cards.set(WIPE, card(WIPE, 'Sorcery', '{1}'));
  cards.set(COUNTER, card(COUNTER, 'Instant', '{1}'));
  cards.set(FLASH_ANSWER, card(FLASH_ANSWER, 'Creature — Elf', '{1}'));
  cards.set(LAND_ANSWER, card(LAND_ANSWER, 'Land', ''));
  const cardTags = new Map<number, number[]>();
  const tag = (ids: number[], index: number) => {
    for (const id of ids) cardTags.set(id, [...(cardTags.get(id) ?? []), index]);
  };
  tag(range(1, THEME_TAG_MIN_CARDS), RARE);
  tag(range(COMMON_FROM, COMMON_CARDS), COMMON);
  tag(range(TINY_FROM, TINY_CARDS), TINY);
  tag(range(1, WIDE_CARDS), WIDE);
  tag([KILL], tagAt('removal'));
  tag([KILL], tagAt('removalCreature'));
  tag([WIPE], tagAt('removalPermanent'));
  tag([COUNTER], tagAt('counterspell'));
  tag([FLASH_ANSWER, LAND_ANSWER], tagAt('removal'));
  tag([FLASH_ANSWER, LAND_ANSWER], tagAt('removalArtifact'));
  const nonland = new Set([...cards.keys()].filter((id) => ![FOREST, LAND, LAND_ANSWER].includes(id)));
  return {
    cards,
    nonland,
    mana: new Map([
      [FOREST, { producedMana: 'G' }],
      [LAND, { producedMana: 'G' }],
    ]),
    basics: new Map([['G', card(FOREST, 'Basic Land — Forest', '')]]),
    text: new Map([[FOREST, '({t}: add {g}.)']]),
    tapped: new Set<number>(),
    tagIds: [...ANSWER_TAGS, 'rare', 'common', 'tiny', 'wide'],
    cardTags,
    keywords: new Map([[FLASH_ANSWER, ['flash']]]),
    ...extra,
  } as unknown as HealthData;
}

describe('the theme check (T132)', () => {
  const themeOf = themeReader(fixture());
  const rare = themeOf(range(1, 10));
  const common = themeOf(range(COMMON_FROM, 10));

  it('reads a shared tag, a rarer one counting more', () => {
    expect(rare).toBeCloseTo(Math.log((SPELLS + 4) / THEME_TAG_MIN_CARDS));
    expect(common).toBeCloseTo(Math.log((SPELLS + 4) / COMMON_CARDS));
    expect(rare).toBeGreaterThan(common);
  });

  it('counts nothing for a tag on too few or too many cards', () => {
    // These spells share TINY and WIDE and nothing else.
    expect(themeOf(range(TINY_FROM, 10))).toBe(0);
  });

  it('falls as spells that share nothing take the place of ones that do, and never reads lands', () => {
    const mixed = themeOf([...range(1, 5), ...range(2700, 5)]);
    expect(mixed).toBeGreaterThan(0);
    expect(mixed).toBeLessThan(rare);
    expect(themeOf([...range(1, 10), LAND, LAND_ANSWER])).toBe(rare);
    expect(themeOf([1])).toBe(0);
  });
});

describe('the instant-speed answers check (T132)', () => {
  const answersOf = instantAnswersReader(fixture());

  it('counts the answers at instant speed: instants and flash', () => {
    expect(answersOf([KILL, COUNTER])).toBe(2);
    expect(answersOf([WIPE])).toBe(0);
    expect(answersOf([KILL, FLASH_ANSWER])).toBe(2);
  });

  it('reads no answer from a land or an untagged spell', () => {
    expect(answersOf([LAND_ANSWER, 1, 2])).toBe(0);
  });
});

describe("a deck's checks (T132)", () => {
  const deck = { commanderIds: [1], cardIds: [...range(2, 40), KILL, WIPE, LAND], basics: new Map([['G' as const, 30]]) };
  const GAMES = 300;

  it('reads every candidate check, the same for the same seed', () => {
    const read = healthReader(fixture());
    const values = read(deck, GAMES, SEED);
    expect(Object.keys(values).sort()).toEqual(HEALTH_CHECKS.map((check) => check.key).sort());
    expect(read(deck, GAMES, SEED)).toEqual(values);
    expect(values.instantAnswers).toBe(1);
    expect(values.theme).toBeGreaterThan(0);
  });

  it("doesn't change when every play rate and deck count in the snapshot does", () => {
    const rates = (rate: number, decks: number) => ({
      decks: Array.from({ length: decks }, (_, i) => ({ id: `archidekt:${i}`, cardIds: range(1, 60), basicLands: 30 })),
      staples: new Map(range(1, SPELLS).map((id) => [id, rate])),
      pages: new Map([['1:0', { decks, cards: range(1, 60).map((id) => ({ id, inclusion: rate })) }]]),
      declaredBrackets: new Map([['archidekt:0', decks]]),
    });
    const few = healthReader(fixture(rates(0.01, 2)))(deck, GAMES, SEED);
    const many = healthReader(fixture(rates(0.99, 500)))(deck, GAMES, SEED);
    expect(many).toEqual(few);
    expect(healthReader(fixture())(deck, GAMES, SEED)).toEqual(few);
  });
});

const check = (key: CheckKey) => {
  const found = HEALTH_CHECKS.find((c) => c.key === key);
  if (!found) throw new Error(`no check ${key}`);
  return found;
};
const values = (over: Partial<CheckValues> = {}): CheckValues => ({
  ...(Object.fromEntries(HEALTH_CHECKS.map((c) => [c.key, 0])) as CheckValues),
  ...over,
});
const noDamage = () => Object.fromEntries(DAMAGE_KINDS.map((kind) => [kind, [] as HealthPair[]])) as Record<DamageKind, HealthPair[]>;
/** `won` pairs the favoured deck wins on theme, then `tied` ties, then `lost` losses. */
const themePairs = (won: number, tied = 0, lost = 0): HealthPair[] => [
  ...Array.from({ length: won }, () => ({ favoured: values({ theme: 2 }), other: values({ theme: 1 }) })),
  ...Array.from({ length: tied }, () => ({ favoured: values({ theme: 1 }), other: values({ theme: 1 }) })),
  ...Array.from({ length: lost }, () => ({ favoured: values({ theme: 1 }), other: values({ theme: 2 }) })),
];
const commander = (key: string, over: Partial<CommanderPairs> = {}): CommanderPairs => ({ key, upgrades: [], damage: noDamage(), ...over });

describe('the two tests (T132)', () => {
  it('reads better by the direction each check names, a tie as a half', () => {
    expect(readsBetter(check('theme'), 2, 1)).toBe(1);
    expect(readsBetter(check('theme'), 1, 2)).toBe(0);
    expect(readsBetter(check('missedLandDrop'), 0.1, 0.2)).toBe(1);
    expect(readsBetter(check('commanderTurn'), 5, 4)).toBe(0);
    expect(readsBetter(check('instantAnswers'), 3, 3)).toBe(0.5);
  });

  it('catches a kind of damage at 90% of pairs, ties counting half', () => {
    const caught = testCheck(
      check('theme'),
      [
        commander('a', { damage: { ...noDamage(), random: themePairs(9, 2) } }),
        commander('b', { damage: { ...noDamage(), random: themePairs(9, 0, 1) } }),
      ],
      RESAMPLES,
      SEED,
    );
    // a: (9 + 1) / 11, b: 9 / 10.
    expect(caught.damage.random.mean).toBeCloseTo((10 / 11 + 0.9) / 2);
    expect(caught.catches).toEqual(['random']);
    expect(caught.damage.fewLands.commanders).toBe(0);
    const missed = testCheck(check('theme'), [commander('a', { damage: { ...noDamage(), random: themePairs(8, 0, 2) } })], RESAMPLES, SEED);
    expect(missed.catches).toEqual([]);
  });

  it('counts each commander once, however many decks it has', () => {
    const result = testCheck(
      check('theme'),
      [commander('big', { upgrades: themePairs(100) }), commander('small', { upgrades: themePairs(0, 0, 1) })],
      RESAMPLES,
      SEED,
    );
    expect(result.upgrades.mean).toBe(0.5);
    expect(result.upgrades.commanders).toBe(2);
  });

  it('favours upgrades only with the share at 55% and the interval above an even split', () => {
    const steady = Array.from({ length: 12 }, (_, i) => commander(`c${i}`, { upgrades: themePairs(6, 0, 4) }));
    expect(testCheck(check('theme'), steady, RESAMPLES, SEED).favoursUpgrades).toBe(true);
    // The same mean from two commanders who disagree: the interval reaches below 50%.
    const split = [commander('a', { upgrades: themePairs(10) }), commander('b', { upgrades: themePairs(2, 0, 8) })];
    const result = testCheck(check('theme'), split, RESAMPLES, SEED);
    expect(result.upgrades.mean).toBeCloseTo(0.6);
    expect(result.favoursUpgrades).toBe(false);
    const low = Array.from({ length: 12 }, (_, i) => commander(`c${i}`, { upgrades: themePairs(53, 0, 47) }));
    expect(testCheck(check('theme'), low, RESAMPLES, SEED).favoursUpgrades).toBe(false);
  });
});

describe('holding up on other commanders (T132)', () => {
  const passed = (favoursUpgrades: boolean, catches: DamageKind[] = []) => ({ key: 'theme' as const, favoursUpgrades, catches });

  it('needs a test passed before to be passed again', () => {
    expect(holdsUp(passed(true), passed(true))).toBe(true);
    // Another kind of damage is still the catches-damage test.
    expect(holdsUp(passed(false, ['random']), passed(false, ['fewLands']))).toBe(true);
    expect(holdsUp(passed(true, ['random']), passed(false, ['random']))).toBe(true);
    expect(holdsUp(passed(true), passed(false, ['random']))).toBe(false);
    expect(holdsUp(passed(false, ['random']), passed(true))).toBe(false);
    expect(holdsUp(passed(false), passed(true, ['random']))).toBe(false);
  });
});

describe('the keep rule (T132)', () => {
  const share = (mean: number) => ({ mean, low: mean, high: mean, halfWidth: 0, commanders: 10 });
  const result = (key: CheckKey, upgrades: number, damage: Partial<Record<DamageKind, number>> = {}): CheckResult => ({
    key,
    upgrades: share(upgrades),
    damage: Object.fromEntries(DAMAGE_KINDS.map((kind) => [kind, share(damage[kind] ?? 0.5)])) as CheckResult['damage'],
    favoursUpgrades: upgrades >= 0.55,
    catches: DAMAGE_KINDS.filter((kind) => (damage[kind] ?? 0) >= 0.9),
  });

  it('keeps a check that passes either test and drops one that passes neither, with the reason', () => {
    const out = verdicts(
      [result('theme', 0.5, { random: 0.97 }), result('playBy2', 0.7), result('unspentMana', 0.45, { fewLands: 0.8 })],
      [],
    );
    expect(out.map((v) => v.kept)).toEqual([true, true, false]);
    expect(out[0]?.reason).toContain('catches random (97%)');
    expect(out[1]?.reason).toContain('favours upgrades');
    expect(out[2]?.reason).toContain('passes neither test');
    expect(out[2]?.reason).toContain('80% (few lands)');
  });

  it('keeps the better of two checks that say the same thing', () => {
    const results = [result('playBy3', 0.6), result('playBy2', 0.7), result('manaSpentBy3', 0.65, { fewLands: 0.95 })];
    const same = [
      { a: 'playBy2' as const, b: 'playBy3' as const, correlation: 0.93 },
      { a: 'manaSpentBy3' as const, b: 'playBy2' as const, correlation: 0.89 },
    ];
    const out = verdicts(results, same);
    expect(out.map((v) => [v.key, v.kept])).toEqual([
      ['playBy3', false],
      ['playBy2', true],
      ['manaSpentBy3', true],
    ]);
    expect(out[0]?.reason).toContain('says the same as A play by turn 2');
  });

  it('measures agreement by rank, with each check turned so that higher is better', () => {
    expect(rankCorrelation([1, 2, 3, 4], [10, 20, 30, 400])).toBeCloseTo(1);
    expect(rankCorrelation([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1);
    expect(rankCorrelation([1, 1, 1], [1, 2, 3])).toBe(0);
    expect(rankCorrelation([1, 2, 2, 3], [1, 2, 2, 3])).toBeCloseTo(1);
    // Decks that spend more mana leave less unspent: opposite numbers, the same verdict on every deck.
    const decks = [1, 2, 3, 4, 5].map((n) => values({ manaSpentBy6: n, unspentMana: 10 - n, theme: n % 2 }));
    const pair = checkCorrelations(decks).find((c) => c.a === 'manaSpentBy6' && c.b === 'unspentMana');
    expect(pair?.correlation).toBeCloseTo(1);
  });
});
