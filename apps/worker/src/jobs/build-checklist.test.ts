import { describe, expect, it } from 'vitest';
import { bracketLimitsOf, comboIndex, parseBracketRules, type BracketCards, type IndexedCombo } from '@mtg/core/commander';
import type { CardId, StatTargets } from '@mtg/core/contract';
import { buildTally, type TallyCard } from '@mtg/core/journey';
import type { BracketBandCounts, CardPlayRates, CorpusSettings } from '@mtg/core/scoring';
import {
  CHECKLIST_VERSION,
  cellKey,
  checkBuild,
  checklistChanges,
  completeComboList,
  curveMeanManaValue,
  INTERACTION_KINDS,
  parseChecklistSummary,
  rulesBroken,
  summariseCell,
  type BuildChecklist,
  type ChecklistInput,
  type ChecklistSummary,
  type InteractionKind,
} from './build-checklist';
import { playedRate } from './eval-build-checklist';

// Synthetic cards only.
const COMMANDER = 1;
const TUTORS = [11, 12, 13, 14];
const FAST_MANA = 21;
const WIPE = 31;
const SPELL = 41;
const NONBASIC_LAND = 51;
const BASIC = 61;
const COUNTER = 71;

const RULES = parseBracketRules({
  massLandDenialTagIds: [],
  extraTurnTagIds: [],
  massLandDenialFromBracket: 5,
  maxExtraTurnCards: { '1': 0, '2': 1, '3': 1 },
  extraTurnLoopResults: ['Infinite turns'],
  extraTurnLoopFromBracket: 4,
  gameChangerLimits: { '1': 0, '2': 0, '3': 3, '4': 6 },
  categoryLimits: { permanent_fast_mana: { '1': 0, '2': 0, '3': 0, '4': 3 } },
  twoCardComboFromBracket: 4,
});
const CARDS: BracketCards = {
  massLandDenial: new Set(),
  extraTurns: new Set(),
  gameChangerCategories: new Map<number, string>([...TUTORS.map((id) => [id, 'tutors'] as const), [FAST_MANA, 'permanent_fast_mana']]),
  categoryNames: [
    { key: 'tutors', name: 'Tutors' },
    { key: 'permanent_fast_mana', name: 'Permanent Fast Mana' },
  ],
};
const isGameChanger = (id: number) => CARDS.gameChangerCategories?.has(id) ?? false;

const card = (id: number, typeLine: string, roles: string[] = []): TallyCard => ({
  id: id as CardId,
  typeLine,
  manaValue: typeLine.includes('Land') ? 0 : 2,
  gameChanger: isGameChanger(id),
  roles,
  manaCost: typeLine.includes('Land') ? '' : '{1}{G}',
  ...(id === BASIC || id === NONBASIC_LAND ? { producedMana: 'G' } : {}),
});

const TARGETS: StatTargets = {
  source: 'commander',
  label: 'Test decks',
  lands: 3,
  basicLands: 2,
  roles: [{ roleId: 'removal', label: 'Removal', target: 1 }],
  curve: [],
  types: [{ cardType: 'sorcery', label: 'Sorceries', target: 1 }],
  colourSourceCap: null,
  bracketLimits: bracketLimitsOf(RULES, CARDS),
};

function deck(main: readonly number[]) {
  const cards = new Map<number, TallyCard>([
    ...[...TUTORS, FAST_MANA, SPELL].map((id) => [id, card(id, 'Sorcery')] as const),
    [WIPE, card(WIPE, 'Sorcery', ['removal'])],
    [COUNTER, card(COUNTER, 'Instant')],
    [NONBASIC_LAND, card(NONBASIC_LAND, 'Land')],
    [BASIC, card(BASIC, 'Basic Land — Forest')],
  ]);
  const commander = { ...card(COMMANDER, 'Legendary Creature — Elf'), colorIdentity: 'G' };
  const tally = buildTally(
    [...main.map((id) => ({ card: cards.get(id)!, quantity: 1 })), { card: cards.get(BASIC)!, quantity: 2 }],
    [commander],
  );
  return { tally, ids: new Set([COMMANDER, ...main, BASIC]) };
}

const combo = (pieces: number[], minBracket: number): IndexedCombo => ({
  variantId: pieces.join('-'),
  pieces,
  minBracket,
  results: ['Infinite mana'],
  contextualResults: [],
  templateNames: [],
  missing: null,
  commanderPieces: [],
});

describe('checkBuild', () => {
  const check = (main: number[], asked: 2 | 3 | 4, overrides: Partial<ChecklistInput> = {}) => {
    const { tally, ids } = deck(main);
    return checkBuild({
      name: 'Test Commander',
      tally,
      targets: TARGETS,
      asked,
      ids,
      isGameChanger,
      isWipe: (id) => id === WIPE,
      isTapland: (id) => id === NONBASIC_LAND,
      interactionOf: (id): InteractionKind[] => (id === WIPE ? ['creature'] : id === COUNTER ? ['counterspell', 'instantSpeed'] : []),
      inclusion: (id) => (id === SPELL ? 0 : 0.5),
      playedMin: 0.005,
      combos: [],
      rules: RULES,
      cards: CARDS,
      issues: [],
      winRoute: true,
      commanderIds: [COMMANDER],
      openSlots: 0,
      ...overrides,
    });
  };

  it('counts each bracket limit at the bracket asked, by category', () => {
    const result = check([...TUTORS, FAST_MANA, NONBASIC_LAND], 3);
    const limit = (key: string) => result.limits.find((l) => l.key === key);
    expect(limit('gameChangers')).toMatchObject({ count: 5, limit: 3 });
    expect(limit('tutors')).toMatchObject({ count: 4 });
    expect(limit('permanent_fast_mana')).toMatchObject({ count: 1, limit: 0 });
  });

  it("reads the app's Deck stats lines, today's and the bracket group's", () => {
    // Three sorceries against a target of one: off by more than the one card the tolerance allows.
    const result = check([WIPE, SPELL, FAST_MANA, NONBASIC_LAND], 4, {
      bandTargets: { ...TARGETS, types: [{ cardType: 'sorcery', label: 'Sorceries', target: 3 }] },
    });
    const line = (key: string) => result.lines.find((l) => l.key === key);
    expect(line('lands')).toMatchObject({ value: 3, target: 3, ok: true });
    expect(line('removal')).toMatchObject({ value: 1, ok: true });
    expect(line('sorcery')).toMatchObject({ value: 3, target: 1, ok: false });
    expect(result.bandLines?.find((l) => l.key === 'sorcery')).toMatchObject({ value: 3, target: 3, ok: true });
  });

  it('counts the measures without a target', () => {
    const result = check([WIPE, SPELL, COUNTER, NONBASIC_LAND], 3);
    expect(result).toMatchObject({ wipes: 1, nonbasicLands: 1, tappedLands: 1, belowPlayedMin: 1, winRoute: true });
    expect(result.interaction).toMatchObject({ creature: 1, counterspell: 1, instantSpeed: 1, graveyard: 0 });
    expect(check([SPELL], 2).winRoute).toBeNull();
  });

  it('counts complete combos above the bracket asked', () => {
    const twoCard = combo([SPELL, WIPE], 2);
    expect(check([SPELL, WIPE], 3, { combos: [twoCard] }).combosOver).toBe(1);
    expect(check([SPELL, WIPE], 4, { combos: [twoCard] }).combosOver).toBe(0);
  });
});

describe('curveMeanManaValue', () => {
  it('weights each bar by its mana value', () => {
    expect(curveMeanManaValue([0, 2, 2])).toBe(1.5);
    expect(curveMeanManaValue([])).toBe(0);
  });
});

describe('completeComboList', () => {
  it('keeps combos whose every piece the deck holds', () => {
    const index = comboIndex([combo([SPELL, WIPE], 4), combo([SPELL, FAST_MANA], 4)]);
    expect(completeComboList(new Set([SPELL, WIPE]), new Set(), index).map((c) => c.variantId)).toEqual([`${SPELL}-${WIPE}`]);
  });
});

const build = (linesOk: boolean[], extra: Partial<BuildChecklist> = {}): BuildChecklist => ({
  name: 'Test Commander',
  lines: linesOk.map((ok, i) => ({ key: `line${i}`, group: 'roles', label: `Line ${i}`, value: ok ? 5 : 1, target: 5, ok })),
  bandLines: null,
  limits: [{ key: 'gameChangers', label: 'Game Changers', count: 2, limit: 3 }],
  commanderBreaks: [],
  openSlots: 0,
  combosOver: 0,
  issues: [],
  winRoute: null,
  hardToCast: 0,
  curveCardsOff: 4,
  meanManaValue: 3,
  targetManaValue: 3,
  wipes: 0,
  nonbasicLands: 10,
  tappedLands: 0,
  interaction: Object.fromEntries(INTERACTION_KINDS.map((k) => [k, 1])) as Record<InteractionKind, number>,
  belowPlayedMin: 0,
  ...extra,
});
const over = { limits: [{ key: 'gameChangers', label: 'Game Changers', count: 4, limit: 3 }] };

describe('summariseCell', () => {
  it('counts builds in range, short and over per line, and the builds furthest off', () => {
    const cell = summariseCell([build([true, true]), build([true, false], { ...over, name: 'Short One' })]);
    expect(cell.allLinesOk).toBe(1);
    expect(cell.allButCurveOk).toBe(1);
    expect(cell.lines['line1']).toMatchObject({ builds: 2, inRange: 1, short: 1, over: 0, meanValue: 3, meanGap: -2 });
    expect(cell.lines['line1']!.worst).toEqual([{ name: 'Short One', value: 1, target: 5 }]);
    expect(cell.limits['gameChangers']).toMatchObject({ builds: 2, over: 1, meanCount: 3 });
    expect(cell.wipes.flagged).toBe(2);
  });

  it('names the builds over a limit, and keeps apart those over through their commander alone', () => {
    const cell = summariseCell([
      build([true], { ...over, name: 'Over One' }),
      build([true], { ...over, commanderBreaks: ['gameChangers'] }),
    ]);
    expect(cell.limits['gameChangers']).toMatchObject({ over: 1, overBy: ['Over One'], commanderOver: 1 });
  });

  it('counts illegal decks by issue', () => {
    const cell = summariseCell([build([true], { issues: ['NOT_OWNED'] }), build([true])]);
    expect(cell).toMatchObject({ illegal: 1, issues: { NOT_OWNED: 1 } });
  });
});

describe('checklistChanges', () => {
  const summary = (builds: BuildChecklist[]): ChecklistSummary => ({
    version: CHECKLIST_VERSION,
    describe: 'test',
    yardstick: null,
    cells: { [cellKey('top', 'ManaBox', '3')]: summariseCell(builds) },
  });
  const fine = () => build([true, true]);
  const short = () => build([true, false]);

  it('lists lines that moved by two builds or more, better and worse, and every new rule break', () => {
    const before = summary([fine(), fine(), fine()]);
    const after = summary([fine(), short(), build([true, false], over)]);
    const changes = checklistChanges(after, before);
    expect(changes.map((c) => [c.what, c.worse])).toEqual([
      ['Every line in range', true],
      ['Every line but the curve in range', true],
      ['Line 1', true],
      ['Game Changers over the limit', true],
    ]);
    expect(checklistChanges(before, after).every((c) => !c.worse)).toBe(true);
  });

  it('ignores a one-build wobble on a line', () => {
    expect(checklistChanges(summary([fine(), short()]), summary([fine(), fine()]))).toEqual([]);
  });

  it('skips a cell whose build count changed', () => {
    expect(checklistChanges(summary([short()]), summary([fine(), fine()]))).toEqual([]);
  });

  it('counts the rules a run broke', () => {
    expect(rulesBroken(summary([build([true], over), build([true], { combosOver: 1, issues: ['NOT_LEGAL'] })]))).toBe(3);
  });

  it('refuses a summary of another version', () => {
    expect(() => parseChecklistSummary(JSON.stringify({ version: CHECKLIST_VERSION + 1, cells: {} }), 'old.json')).toThrow(/version/);
  });
});

describe('"almost never played" by bracket band (T145)', () => {
  /** The commander's decks per band [low, mid, high, cedh]: mid and above hold over minDecks. */
  const BAND_DECKS: BracketBandCounts = [200, 60, 30, 10];
  const MIN_DECKS = 50;
  /** Played by every casual deck and no other. */
  const CASUAL_DECKS = 200;
  const corpus = { settings: { minDecks: MIN_DECKS } as CorpusSettings, bandDeckCounts: BAND_DECKS };
  /** Every counted deck (cedh holds TopDeck's beside them) could have run the card. */
  const COUNTED_DECKS = BAND_DECKS[0] + BAND_DECKS[1] + BAND_DECKS[2];
  const rates = (inclusion: number | null, bands: BracketBandCounts | null) =>
    ({
      commanderRate: inclusion === null ? null : { inclusion, synergy: 0 },
      bandDecksWith: bands,
      evidence: { scope: 'commander', commanderDeckCount: COUNTED_DECKS },
    }) as CardPlayRates;
  const casual = rates(CASUAL_DECKS / 300, [CASUAL_DECKS, 0, 0, 0]);

  it('reads every bracket by default, as T142 does, null without a rate', () => {
    expect(playedRate(casual, corpus, 'mid', 'all')).toBeCloseTo(CASUAL_DECKS / 300);
    expect(playedRate(rates(null, null), corpus, 'mid', 'all')).toBeNull();
  });

  it("reads the asked band and above with 'asked', every bracket at 1–2 and under minDecks", () => {
    expect(playedRate(casual, corpus, 'mid', 'asked')).toBe(0);
    expect(playedRate(casual, corpus, 'low', 'asked')).toBeCloseTo(CASUAL_DECKS / BAND_DECKS.reduce((a, b) => a + b, 0));
    // High and cedh hold 40 decks, under minDecks: every bracket again.
    expect(playedRate(casual, corpus, 'high', 'asked')).toBeCloseTo(CASUAL_DECKS / 300);
  });
});
