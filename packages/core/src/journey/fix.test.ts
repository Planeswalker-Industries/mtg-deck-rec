import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, ComboRef, DeckCombo, IsoDateTime, OracleId, StatChoices, StatTargets } from '../contract';
import { limitOver, limitUseText } from '../formats/commander/bracket';
import {
  applyCard,
  BRACKET_LINE,
  buildTally,
  CURVE_CARDS_OFF_MAX,
  CURVE_LINE,
  gradeDeck,
  reportWithMoves,
  scoreWithMoves,
  stateFlips,
  toTallyCard,
  type BracketInput,
  type DeckTally,
  type TallyEntry,
} from './deck-tally';
import {
  addBreaksBand,
  comboPiecesToKeep,
  fixBrowser,
  fixSelectionAllowed,
  fixLines,
  MAX_FIX_IN_OPTIONS,
  MAX_FIX_MOVES,
  MAX_FIX_OUT_OPTIONS,
  nextFixMove,
  planFixes,
  type FixBrowser,
  type FixCard,
  type FixInput,
  type FixMove,
} from './fix';

const RAMP = 'ramp-role';
const DRAW = 'draw-role';
const FOREST = 500;
/** Nonland cards per mana value in the test deck and its targets: 63 spells beside 36 lands. */
const CURVE = [0, 9, 14, 14, 10, 8, 5, 3];
const SPELLS = CURVE.reduce((a, b) => a + b, 0);
/** The swap test's cards to move to seven: plain instants at or under this mana value (enough of them to put the curve off). */
const CHEAP_MANA_VALUE = 3;

const targets: StatTargets = {
  source: 'commander',
  label: 'Test decks (500)',
  lands: 36,
  basicLands: 20,
  roles: [
    { roleId: RAMP, label: 'Ramp', target: 10 },
    { roleId: DRAW, label: 'Card advantage', target: 10 },
  ],
  curve: CURVE,
  types: [
    { cardType: 'creature', label: 'Creatures', target: 32 },
    { cardType: 'instant', label: 'Instants', target: 31 },
  ],
  colourSourceCap: null,
  bracketLimits: {
    massLandDenialFromBracket: 4,
    maxExtraTurnCards: { '1': 0, '2': 2, '3': 2 },
    extraTurnLoopResults: ['Infinite turns'],
    extraTurnLoopFromBracket: 4,
    gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
    categoryLimits: {},
    twoCardComboFromBracket: 1,
    gameChangerCategories: [],
  },
};

const summary = (id: number, name: string, typeLine: string, over: Partial<CardSummary> = {}): CardSummary => ({
  id: id as CardId,
  oracleId: `oracle-${id}` as OracleId,
  name,
  slug: name.toLowerCase().replace(/\W+/g, '-'),
  manaValue: 2,
  manaCost: '{1}{G}',
  typeLine,
  colorIdentity: 'G',
  images: null,
  gameChanger: false,
  keywords: [],
  price: null,
  ...over,
});

const fixCard = (card: CardSummary, score: number, roles: readonly string[] = []): FixCard => ({ card, roles, score, owned: null });
const land = (over: Partial<CardSummary> = {}) => ({ manaValue: 0, manaCost: '', producedMana: 'G', ...over });

const commander = toTallyCard(summary(1000, 'Commander', 'Legendary Creature — Elf', { manaCost: '{2}{G}', manaValue: 3 }), []);
const forest = fixCard(summary(FOREST, 'Forest', 'Basic Land — Forest', land()), 0.5);

interface DeckShape {
  ramp?: number;
  draw?: number;
  basics?: number;
  /** Per spell index: changes to the card. */
  spell?: (index: number) => Partial<CardSummary>;
}

/** A 99-card green deck on its targets: 36 lands (20 Forests), 63 spells on the curve, half creatures, 10 ramp and 10 draw. */
function deck({ ramp = 10, draw = 10, basics = 20, spell }: DeckShape = {}) {
  const manaValues = CURVE.flatMap((count, manaValue) => Array.from({ length: count }, () => manaValue));
  // Roles go to spells spread over the curve and both card types.
  const order = Array.from({ length: SPELLS }, (_, i) => (i * 17) % SPELLS);
  const roleOf = new Map<number, string[]>();
  order.slice(0, ramp).forEach((i) => roleOf.set(i, [RAMP]));
  order.slice(ramp, ramp + draw).forEach((i) => roleOf.set(i, [DRAW]));
  const spells = manaValues.map((manaValue, i) =>
    // Later spells fit better: the weakest fit is spell 1.
    fixCard(
      summary(i + 1, `Spell ${String(i + 1).padStart(2, '0')}`, i % 2 === 0 ? 'Creature — Elf' : 'Instant', { manaValue, ...spell?.(i) }),
      0.2 + i * 0.01,
      roleOf.get(i) ?? [],
    ),
  );
  const nonbasics = Array.from({ length: 36 - basics }, (_, i) =>
    fixCard(summary(200 + i, `Land ${String(i + 1).padStart(2, '0')}`, 'Land', land()), 0.6 + i * 0.01),
  );
  const cards = [...spells, ...nonbasics, forest];
  const entries: TallyEntry[] = cards.map((c) => ({ card: toTallyCard(c.card, c.roles), quantity: c.card.id === FOREST ? basics : 1 }));
  return { cards, entries, tally: buildTally(entries, [commander]) };
}

/** Cards to bring in: ten each of ramp creatures, draw instants and plain creatures, best first, and a Forest. */
const ins: FixCard[] = [
  ...Array.from({ length: 10 }, (_, i) => fixCard(summary(300 + i, `Ramp In ${i}`, 'Creature — Elf'), 0.9 - i * 0.01, [RAMP])),
  ...Array.from({ length: 10 }, (_, i) => fixCard(summary(320 + i, `Draw In ${i}`, 'Instant', { manaValue: 3 }), 0.8 - i * 0.01, [DRAW])),
  ...Array.from({ length: 10 }, (_, i) => fixCard(summary(340 + i, `Plain In ${i}`, 'Creature — Elf', { manaValue: 3 }), 0.7 - i * 0.01)),
  forest,
];

const bracket = (over: Partial<BracketInput> = {}): BracketInput => ({
  chosen: 3,
  signals: {
    gameChangerCount: 0,
    gameChangerCategoryIds: {},
    massLandDenialIds: [],
    extraTurnIds: [],
    comboBracket: null,
    powerBracket: null,
    competitiveShare: null,
    liftIds: [],
    extraTurnLoop: false,
  },
  combos: [],
  overBracketAdds: new Map<CardId, ComboRef[]>(),
  ...over,
});

const input = (built: ReturnType<typeof deck>, over: Partial<FixInput> = {}): FixInput => ({
  tally: built.tally,
  targets,
  bracket: bracket(),
  pool: { ins, deck: built.cards },
  skipped: [],
  choices: {},
  addedIds: [],
  protectedIds: [],
  illegalIds: [],
  ...over,
});

const rolesOf = (given: FixInput, id: CardId) => [...given.pool.ins, ...given.pool.deck].find((c) => c.card.id === id)?.roles ?? [];

/** The deck with the moves applied, one at a time, checking that no move pushes a line out of its band. */
function applied(given: FixInput, moves: readonly FixMove[]): DeckTally {
  const tally = buildTally([...given.tally.main.values()], given.tally.commanders);
  const offLines = () => {
    const report = gradeDeck(tally, given.targets, given.bracket);
    return new Set([
      ...report.stats.filter((s) => !s.ok).map((s) => s.key),
      // The curve is one line (T144): a bar may leave its band while the line stays in line.
      ...(report.curve.ok ? [] : [CURVE_LINE]),
    ]);
  };
  for (const move of moves) {
    const before = offLines();
    applyCard(tally, toTallyCard(move.in, rolesOf(given, move.in.id)), 1);
    applyCard(tally, toTallyCard(move.out, rolesOf(given, move.out.id)), -1);
    for (const key of offLines()) expect(before.has(key), `${move.in.name} for ${move.out.name} broke ${key}`).toBe(true);
  }
  return tally;
}

const value = (tally: DeckTally, role: string) => tally.roles.get(role) ?? 0;

describe('nextFixMove and planFixes', () => {
  it('offers nothing for a deck already in line', () => {
    const given = input(deck());
    expect(gradeDeck(given.tally, targets, given.bracket).level).toBe('ok');
    expect(nextFixMove(given)).toBeNull();
    expect(planFixes(given)).toEqual([]);
    expect(fixLines(given)).toEqual([]);
  });

  it('brings a short role into its band with its best cards, taking out the weakest fits', () => {
    const given = input(deck({ ramp: 5 }));
    const moves = planFixes(given);
    // 5 of 10, band 8–12: three moves.
    expect(moves.map((m) => [m.line, m.in.name])).toEqual([
      [RAMP, 'Ramp In 0'],
      [RAMP, 'Ramp In 1'],
      [RAMP, 'Ramp In 2'],
    ]);
    // Spell 01, the weakest fit, is ramp itself: taking it out would help nothing.
    expect(moves[0]?.out.name).toBe('Spell 02');
    expect(moves.every((m) => !rolesOf(given, m.out.id).includes(RAMP))).toBe(true);
    const after = applied(given, moves);
    expect(value(after, RAMP)).toBe(8);
    expect(gradeDeck(after, targets, given.bracket).level).toBe('ok');
    expect(nextFixMove(given)).toEqual(moves[0]);
  });

  it('takes a role over its band down by its weakest cards, bringing in what a short line needs', () => {
    const given = input(deck({ ramp: 16, draw: 5 }));
    const moves = planFixes(given);
    const after = applied(given, moves);
    expect(value(after, RAMP)).toBe(12);
    // In its band (8 to 12): which draw cards come in depends on the curve's slack (T144: one line, not every bar).
    expect(value(after, DRAW)).toBeGreaterThanOrEqual(8);
    expect(value(after, DRAW)).toBeLessThanOrEqual(12);
    expect(gradeDeck(after, targets, given.bracket).level).toBe('ok');
    // The over-full role is taken first (roles in their configured order, largest gap first): out ramp, in draw.
    expect(moves[0]?.line).toBe(RAMP);
    expect(rolesOf(given, moves[0]!.out.id)).toEqual([RAMP]);
    expect(rolesOf(given, moves[0]!.in.id)).toEqual([DRAW]);
  });

  it('ends, and never breaks a band, on a deck that is far off', () => {
    const given = input(deck({ ramp: 0, draw: 22, basics: 30 }));
    const moves = planFixes(given);
    expect(moves.length).toBeLessThanOrEqual(MAX_FIX_MOVES);
    const after = applied(given, moves);
    expect(planFixes({ ...given, tally: after, addedIds: moves.map((m) => m.in.id) })).toEqual([]);
    // No card comes in twice or goes out after it came in.
    const broughtIn = moves.map((m) => m.in.id);
    expect(new Set(broughtIn).size).toBe(broughtIn.length);
    expect(moves.some((m) => broughtIn.includes(m.out.id))).toBe(false);
  });

  it('does not offer a skipped pair again, but either card may come back in another pair', () => {
    const given = input(deck({ ramp: 7 }));
    const first = nextFixMove(given)!;
    const skipped = [{ inId: first.in.id, outId: first.out.id }];
    const second = nextFixMove({ ...given, skipped })!;
    expect(second.in.id).toBe(first.in.id);
    expect(second.out.id).not.toBe(first.out.id);
    // With every in card for the line skipped against every out card, the line reads skipped.
    const all = given.pool.ins.flatMap((i) => given.pool.deck.map((o) => ({ inId: i.card.id, outId: o.card.id })));
    expect(nextFixMove({ ...given, skipped: all })).toBeNull();
    expect(fixLines({ ...given, skipped: all })).toEqual([{ line: RAMP, gap: 1, blocked: 'skipped' }]);
  });

  it('never takes out a kept combo piece or a card added this round', () => {
    const given = input(deck({ ramp: 7 }));
    const [weakest, next] = given.pool.deck.filter((c) => !c.roles.includes(RAMP)).map((c) => c.card.id) as [CardId, CardId];
    expect(nextFixMove(given)?.out.id).toBe(weakest);
    expect(nextFixMove({ ...given, protectedIds: [weakest] })?.out.id).toBe(next);
    expect(nextFixMove({ ...given, addedIds: [weakest] })?.out.id).toBe(next);
  });

  it('keeps the pieces of the combos the bracket allows, not of those over it', () => {
    const combo = (id: string, minBracket: 2 | 4, pieceIds: number[], alsoNeeded: string[] = []): DeckCombo => ({
      id,
      url: '',
      results: ['Win the game'],
      minBracket,
      pieceIds: pieceIds.map((p) => p as CardId),
      alsoNeeded,
    });
    const combos = [combo('fine', 2, [1, 2]), combo('over', 4, [3, 4]), combo('unchecked', 2, [5, 6], ['A Elf'])];
    expect(comboPiecesToKeep(bracket({ combos }), targets.bracketLimits)).toEqual([1, 2]);
  });

  it('counts nothing for an ignored line', () => {
    const given = input(deck({ ramp: 5 }), { choices: { [RAMP]: 'ignore' } });
    expect(planFixes(given)).toEqual([]);
    expect(fixLines(given)).toEqual([]);
    // A buy choice leaves the line counted: the pool decides what it may bring in.
    expect(planFixes({ ...given, choices: { [RAMP]: 'buy' } })).toHaveLength(3);
  });

  it('says why a line has no move: nothing to bring in, or nothing safe to take out', () => {
    const built = deck({ ramp: 5 });
    const noRamp = input(built, { pool: { ins: ins.filter((c) => !c.roles.includes(RAMP)), deck: built.cards } });
    expect(fixLines(noRamp)).toEqual([{ line: RAMP, gap: 3, blocked: 'noCardIn' }]);
    const allKept = input(built, { protectedIds: built.cards.map((c) => c.card.id) });
    expect(fixLines(allKept)).toEqual([{ line: RAMP, gap: 3, blocked: 'noCardOut' }]);
    expect(fixLines(input(built))).toEqual([{ line: RAMP, gap: 3, blocked: null }]);
  });

  it('takes a card that is not legal out first', () => {
    const built = deck({ ramp: 7 });
    const banned = built.cards[40]!.card;
    const move = nextFixMove(input(built, { illegalIds: [banned.id] }))!;
    expect(move.line).toBe('legal');
    expect(move.out.id).toBe(banned.id);
    // The in card is the best one for a short line.
    expect(move.in.name).toBe('Ramp In 0');
  });

  it('takes the copies past the limit out first, and stops at the limit', () => {
    const built = deck({ ramp: 7 });
    // Spell 41 twice, in place of Spell 42 (the same mana value), so the deck stays at 99.
    const twice = built.cards[40]!.card;
    const entries = built.entries
      .filter((e) => e.card.id !== built.cards[41]!.card.id)
      .map((e) => (e.card.id === twice.id ? { ...e, quantity: 2 } : e));
    const given = input(
      { ...built, entries, tally: buildTally(entries, [commander]) },
      { copyLimits: new Map([[twice.id, 1]]), pool: { ins, deck: built.cards.filter((c) => c.card.id !== built.cards[41]!.card.id) } },
    );
    expect(fixLines(given)[0]).toEqual({ line: 'legal', gap: 1, blocked: null });
    const move = nextFixMove(given)!;
    expect(move.line).toBe('legal');
    expect(move.out.id).toBe(twice.id);
    const moves = planFixes(given);
    expect(moves.filter((m) => m.line === 'legal')).toHaveLength(1);
    // One copy stays: it is within its limit once the extra one is out.
    expect(applied(given, moves).main.get(twice.id)?.quantity).toBe(1);
  });

  it('never takes out a card every deck runs, but a copy too many or one that is not legal', () => {
    // Too few ramp and too many draw cards: any plain card may go.
    const built = deck({ ramp: 7, draw: 13 });
    const given = input(built);
    const out = nextFixMove(given)!.out;
    const watched = { ...targets, bracketLimits: { ...targets.bracketLimits, everyDeckIds: [out.id] } };
    const moves = planFixes({ ...given, targets: watched });
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.map((m) => m.out.id)).not.toContain(out.id);
    expect(nextFixMove({ ...given, targets: watched, illegalIds: [out.id] })).toMatchObject({ line: 'legal', out: { id: out.id } });

    const swapped = built.cards.find((c) => c.card.id !== out.id && c.card.manaValue === out.manaValue && c.roles.length === 0)!;
    const entries = built.entries
      .filter((e) => e.card.id !== swapped.card.id)
      .map((e) => (e.card.id === out.id ? { ...e, quantity: 2 } : e));
    const twice = { ...given, targets: watched, tally: buildTally(entries, [commander]), copyLimits: new Map([[out.id, 1]]) };
    const plan = planFixes(twice);
    expect(plan.filter((m) => m.out.id === out.id)).toHaveLength(1);
    expect(applied(twice, plan).main.get(out.id)?.quantity).toBe(1);
  });

  it('leaves copies within the limit alone', () => {
    const built = deck();
    const card = built.cards[40]!.card;
    expect(fixLines(input(built, { copyLimits: new Map([[card.id, 1]]) }))).toEqual([]);
  });

  it('takes Game Changers over the bracket limit out on the bracket line', () => {
    // Four Game Changers in bracket 3, which allows three.
    const built = deck({ spell: (i) => (i >= 50 && i < 54 ? { gameChanger: true } : {}) });
    const given = input(built);
    expect(gradeDeck(given.tally, targets, given.bracket).bracket.ok).toBe(false);
    const moves = planFixes(given);
    expect(moves).toHaveLength(1);
    expect(moves[0]?.line).toBe('bracket');
    expect(moves[0]?.out.name).toBe('Spell 51');
    expect(gradeDeck(applied(given, moves), targets, given.bracket).level).toBe('ok');
  });

  describe('Permanent Fast Mana at bracket 4', () => {
    // Bracket 4 under the December 2026 limits: six Game Changers, three of them Permanent Fast Mana.
    const FAST_MANA_IN = 399;
    const fastMana = (ids: number[]) => ({
      ...targets,
      bracketLimits: {
        ...targets.bracketLimits,
        gameChangerLimits: { '1': 0, '2': 0, '3': 3, '4': 6 },
        categoryLimits: { permanent_fast_mana: { '1': 0, '2': 0, '3': 0, '4': 3 } },
        gameChangerCategories: [{ key: 'permanent_fast_mana', name: 'Permanent Fast Mana', cardIds: ids as CardId[] }],
      },
    });
    // Spells 51 to 54 (indexes 50 to 53) are fast mana Game Changers.
    const withFastMana = (count: number, shape: DeckShape = {}) =>
      deck({ ...shape, spell: (i) => (i >= 50 && i < 50 + count ? { gameChanger: true } : {}) });

    it('names the broken limit and cuts a fourth one', () => {
      const built = withFastMana(4);
      const given = input(built, { targets: fastMana([51, 52, 53, 54]), bracket: bracket({ chosen: 4 }) });
      const report = gradeDeck(given.tally, given.targets, given.bracket);
      expect(report.bracket.ok).toBe(false);
      expect(report.bracket.limits.filter(limitOver).map(limitUseText)).toEqual(['Permanent Fast Mana 4 of 3']);
      const moves = planFixes(given);
      expect(moves).toHaveLength(1);
      expect(moves[0]?.line).toBe('bracket');
      expect(moves[0]?.out.name).toBe('Spell 51');
      expect(gradeDeck(applied(given, moves), given.targets, given.bracket).bracket.ok).toBe(true);
    });

    it('brings fast mana in at the cap only for fast mana going out', () => {
      const built = withFastMana(3, { ramp: 6 });
      const rampFastMana = fixCard(summary(FAST_MANA_IN, 'Fast Mana In', 'Artifact', { gameChanger: true, manaValue: 0 }), 0.99, [RAMP]);
      const given = input(built, {
        targets: fastMana([51, 52, 53, FAST_MANA_IN]),
        bracket: bracket({ chosen: 4 }),
        pool: { ins: [rampFastMana, ...ins], deck: built.cards },
      });
      expect(gradeDeck(given.tally, given.targets, given.bracket).bracket.ok).toBe(true);
      const moves = planFixes(given);
      expect(moves.length).toBeGreaterThan(0);
      const fastManaIds = new Set<number>([51, 52, 53, FAST_MANA_IN]);
      for (const m of moves.filter((m) => m.in.id === FAST_MANA_IN)) expect(fastManaIds.has(m.out.id)).toBe(true);
      expect(gradeDeck(applied(given, moves), given.targets, given.bracket).bracket.ok).toBe(true);
    });
  });

  it('brings in a basic land for a colour short of sources', () => {
    // Twenty of the lands make no green: 16 sources, under what a {G}{G} spell on turn two asks for.
    const base = deck({ spell: (i) => (i === 20 ? { manaCost: '{G}{G}' } : {}) });
    const cards = base.cards.map((c) =>
      c.card.id === FOREST ? fixCard(summary(FOREST, 'Wastes', 'Basic Land — Wastes', land({ producedMana: 'C' })), c.score) : c,
    );
    const entries = cards.map((c) => ({ card: toTallyCard(c.card, c.roles), quantity: c.card.id === FOREST ? 20 : 1 }));
    const realForest = fixCard(summary(501, 'Forest', 'Basic Land — Forest', land()), 0.5);
    const given = input(
      { cards, entries, tally: buildTally(entries, [commander]) },
      { pool: { ins: [...ins.slice(0, -1), realForest], deck: cards } },
    );
    const short = gradeDeck(given.tally, targets, given.bracket).stats.find((s) => s.key === 'sources:G')!;
    expect(short.ok).toBe(false);
    const moves = planFixes(given);
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((m) => m.line === 'sources:G' && m.in.name === 'Forest')).toBe(true);
    const after = gradeDeck(applied(given, moves), targets, given.bracket).stats.find((s) => s.key === 'sources:G')!;
    expect(after.ok).toBe(true);
  });
});

describe('the curve as one line (T144)', () => {
  /** The fixture deck with its two highest spells (both at 7) moved to 6: two bars off, two cards out of place. */
  const shifted = () => deck({ spell: (i) => (i >= SPELLS - 2 ? { manaValue: 6 } : {}) });

  it('offers no curve move and lists no curve line while the line is in line', () => {
    const given = input(shifted());
    const report = gradeDeck(given.tally, targets, given.bracket);
    expect(report.curve.ok).toBe(true);
    expect(report.curve.bars.some((b) => !b.ok)).toBe(true);
    expect(fixLines(given).map((l) => l.line)).not.toContain(CURVE_LINE);
    expect(planFixes(given).some((m) => m.line === CURVE_LINE)).toBe(false);
  });

  it('never takes an in-line curve past its limit', () => {
    // Cheap spells moved up to the limit: any further shift of the curve would put the line off.
    const given = input(deck({ ramp: 5, spell: (i) => (i < CURVE_CARDS_OFF_MAX ? { manaValue: 7 } : {}) }));
    expect(gradeDeck(given.tally, targets, given.bracket).curve.ok).toBe(true);
    const after = applied(given, planFixes(given));
    expect(gradeDeck(after, targets, given.bracket).curve.ok).toBe(true);
  });
});

describe('the card on screen in Deck stats', () => {
  /** +1 per line a move brings in line, −1 per line it puts off. */
  const net = (flips: Map<string, 'ok' | 'off'>) => [...flips.values()].reduce((sum, to) => sum + (to === 'ok' ? 1 : -1), 0);
  const asMove = (card: CardSummary, roles: readonly string[] = []) => toTallyCard(card, roles);

  it('names the curve when a swap with no line of its own moves the score', () => {
    const given = deck();
    // Plain cheap instants out, plain seven-drops in: no role, land or type count moves, only the curve, and by more
    // cards than its line forgives.
    const moved = CURVE_CARDS_OFF_MAX + 1;
    const outs = given.cards
      .filter((c) => c.card.manaValue <= CHEAP_MANA_VALUE && c.card.typeLine === 'Instant' && c.roles.length === 0)
      .slice(0, moved);
    expect(outs).toHaveLength(moved);
    const moves = outs.map((c, i) => ({ in: asMove(summary(400 + i, `Seven ${i}`, 'Instant', { manaValue: 7 })), out: asMove(c.card) }));
    const before = gradeDeck(given.tally, targets, bracket());
    const after = reportWithMoves(given.tally, targets, bracket(), {}, moves);
    const flips = stateFlips(before, after);
    expect(flips.get(CURVE_LINE)).toBe('off');
    expect(net(flips)).toBe(after.okCount - before.okCount);
    expect(after.okCount).toBe(before.okCount - 1);
  });

  it('names the bracket when a game changer would put the deck over it', () => {
    const given = deck();
    const out = given.cards.find((c) => c.card.manaValue === 2 && c.card.typeLine === 'Instant' && c.roles.length === 0)!;
    const moves = [{ in: asMove(summary(410, 'Changer', 'Instant', { gameChanger: true })), out: asMove(out.card) }];
    const before = gradeDeck(given.tally, targets, bracket({ chosen: 1 }));
    const after = reportWithMoves(given.tally, targets, bracket({ chosen: 1 }), {}, moves);
    const flips = stateFlips(before, after);
    expect(flips.get(BRACKET_LINE)).toBe('off');
    expect(net(flips)).toBe(after.okCount - before.okCount);
  });

  it('leaves ignored lines out, so the flips still add up to the score', () => {
    const given = input(deck({ ramp: 5 }));
    const moves = planFixes(given).map((m) => ({
      in: toTallyCard(m.in, rolesOf(given, m.in.id)),
      out: toTallyCard(m.out, rolesOf(given, m.out.id)),
    }));
    const choiceSets: StatChoices[] = [{}, { [RAMP]: 'ignore' }];
    for (const choices of choiceSets) {
      const before = gradeDeck(given.tally, targets, given.bracket, given.tally, choices);
      const after = reportWithMoves(given.tally, targets, given.bracket, choices, moves);
      const flips = stateFlips(before, after);
      expect(flips.has(RAMP)).toBe(!(RAMP in choices));
      expect(net(flips)).toBe(after.okCount - before.okCount);
    }
  });
});

describe('the Fix screens (T087)', () => {
  it('tries the focused line first, and the usual order after it', () => {
    const given = input(deck({ ramp: 5, draw: 5 }));
    expect(nextFixMove(given)?.line).toBe(RAMP);
    expect(nextFixMove({ ...given, focusLine: DRAW })?.line).toBe(DRAW);
    // A line that needs nothing changes nothing.
    expect(nextFixMove({ ...given, focusLine: 'lands' })?.line).toBe(RAMP);
    expect(planFixes({ ...given, focusLine: DRAW })[0]?.line).toBe(RAMP);
  });

  it('scores the deck with the selected moves made, leaving the tally as it was', () => {
    const given = input(deck({ ramp: 5 }));
    const moves = planFixes(given).map((m) => ({
      in: toTallyCard(m.in, rolesOf(given, m.in.id)),
      out: toTallyCard(m.out, rolesOf(given, m.out.id)),
    }));
    const before = scoreWithMoves(given.tally, targets, given.bracket, {}, []);
    const after = scoreWithMoves(given.tally, targets, given.bracket, {}, moves);
    expect(before.okCount).toBe(before.total - 1);
    expect(after.okCount).toBe(after.total);
    // Two of the three moves leave ramp at 7, still under its band.
    expect(scoreWithMoves(given.tally, targets, given.bracket, {}, moves.slice(0, 2)).okCount).toBe(before.okCount);
    expect(value(given.tally, RAMP)).toBe(5);
    // A card on screen alone: one in, none out.
    expect(scoreWithMoves(given.tally, targets, given.bracket, { [RAMP]: 'ignore' }, [{ in: moves[0]!.in, out: null }]).total).toBe(
      before.total - 1,
    );
  });

  it('says when one more copy of a card would leave a line above its band', () => {
    const { tally } = deck({ ramp: 12 });
    const ramp = toTallyCard(summary(900, 'More Ramp', 'Instant', { manaValue: 2 }), [RAMP]);
    const plain = toTallyCard(summary(901, 'Plain', 'Instant', { manaValue: 2 }), []);
    // Ramp is 12 of 10, the top of its band: a thirteenth is over it.
    expect(addBreaksBand(tally, targets, ramp)).toBe(true);
    expect(addBreaksBand(tally, targets, ramp, { [RAMP]: 'ignore' })).toBe(false);
    expect(addBreaksBand(tally, targets, plain)).toBe(false);
    // The mana value 7 bar holds 3 of 3 with a band of one card: a fifth is over it, a fourth is not.
    const seven = toTallyCard(summary(902, 'Big', 'Instant', { manaValue: 7 }), []);
    expect(addBreaksBand(tally, targets, seven)).toBe(false);
    applyCard(tally, seven, 1);
    expect(addBreaksBand(tally, targets, toTallyCard(summary(903, 'Bigger', 'Instant', { manaValue: 8 }), []))).toBe(true);
  });
});

describe('the order of the cards to bring in', () => {
  it("tries the in cards in the pool's order, so an owned card the server put first comes in first", () => {
    const built = deck({ ramp: 6 });
    const [best, second] = [ins[0]!, ins[1]!];
    // Owned first: the server lists the owned card ahead of one that scores a little higher.
    const owned: FixCard = { ...second, owned: { quantity: 1 } };
    const moves = planFixes(input(built, { pool: { ins: [owned, best, forest], deck: built.cards } }));
    expect(moves.map((m) => m.in.name)).toEqual([second.card.name, best.card.name]);
  });
});

describe('cards for lines opened to buying (T086)', () => {
  const bought = (id: number, score: number, buyFor: string[]): FixCard => ({
    ...fixCard(summary(id, `Bought ${id}`, 'Creature — Elf'), score, [RAMP]),
    buyFor,
  });

  it('brings in an unowned card only after every card the collection supplies', () => {
    // Ramp is 6 against 10: two short of the low edge of its band.
    const built = deck({ ramp: 6 });
    const pool = { ins: [ins[0]!, bought(400, 0.99, [RAMP]), bought(401, 0.98, [RAMP]), forest], deck: built.cards };
    const moves = planFixes(input(built, { pool }));
    expect(moves.map((m) => m.in.name)).toEqual(['Ramp In 0', 'Bought 400']);
    expect(moves.every((m) => m.line === RAMP)).toBe(true);
  });

  it('leaves an unowned card out of a line it was not opened for', () => {
    const built = deck({ ramp: 6 });
    const given = input(built, { pool: { ins: [bought(400, 0.99, [DRAW]), forest], deck: built.cards } });
    expect(planFixes(given)).toEqual([]);
    expect(fixLines(given)).toEqual([{ line: RAMP, gap: 2, blocked: 'noCardIn' }]);
  });
});

describe('a spend budget (T091)', () => {
  const priced = (c: FixCard, usd: number): FixCard => ({
    ...c,
    card: { ...c.card, price: { usd, finish: 'nonfoil', asOf: '2026-11-15T00:00:00Z' as IsoDateTime, source: 'scryfall' } },
  });
  const ramp = ins.slice(0, 10);

  it('auto plan total stays within spend', () => {
    // Ramp is 5 against 10: three moves. $10 pays for two $4 cards; the third $4 card no longer fits, the $1 one does.
    const pool = {
      ins: [priced(ramp[0]!, 4), priced(ramp[1]!, 4), priced(ramp[2]!, 4), priced(ramp[3]!, 1), forest],
      deck: deck({ ramp: 5 }).cards,
    };
    const given = input(deck({ ramp: 5 }), { pool, spendLeftUsd: 10 });
    const moves = planFixes(given);
    expect(moves.map((m) => m.in.name)).toEqual(['Ramp In 0', 'Ramp In 1', 'Ramp In 3']);
    expect(moves.reduce((sum, m) => sum + (m.in.price?.usd ?? 0), 0)).toBeLessThanOrEqual(10);
  });

  it('spent over budget leaves owned and basics', () => {
    const owned: FixCard = { ...priced(ramp[4]!, 30), owned: { quantity: 1 } };
    // One short of the band, so the one card the money allows is enough to pass it.
    const built = deck({ ramp: 7 });
    const given = input(built, {
      pool: { ins: [priced(ramp[0]!, 1), priced(ramp[1]!, 1), owned, forest], deck: built.cards },
      spendLeftUsd: 0,
    });
    const moves = planFixes(given);
    expect(moves.map((m) => m.in.name)).toEqual(['Ramp In 4']);
    expect(nextFixMove(given)?.in.name).toBe('Ramp In 4');
  });

  it('never brings in an unpriced card to buy under a spend budget', () => {
    const built = deck({ ramp: 6 });
    // The test pool's cards carry no price.
    expect(planFixes(input(built, { spendLeftUsd: 100 })).filter((m) => m.line === RAMP)).toEqual([]);
  });

  it('no budget is identical', () => {
    const built = deck({ ramp: 5, draw: 14 });
    expect(planFixes(input(built, { spendLeftUsd: undefined }))).toStrictEqual(planFixes(input(built)));
  });
});

/** Every pair a browser lists, grouped by the card going out. */
function browseAll(browser: FixBrowser): { out: CardSummary; ins: CardSummary[] }[] {
  const outs: { out: CardSummary; ins: CardSummary[] }[] = [];
  for (let o = 0; browser.out(o); o += 1) {
    const ins: CardSummary[] = [];
    for (let i = 0; browser.in(o, i); i += 1) ins.push(browser.in(o, i)!);
    outs.push({ out: browser.out(o)!, ins });
  }
  return outs;
}

describe('browsing the pairs Fix offers (T104)', () => {
  const built = deck({ ramp: 7 });
  /** The file's other inputs: a short line, an over line, a focus, and none. */
  const cases: [string, FixInput][] = [
    ['in line', input(deck())],
    ['short role', input(deck({ ramp: 5 }))],
    ['over role', input(deck({ ramp: 16, draw: 5 }))],
    ['far off', input(deck({ ramp: 0, draw: 22, basics: 30 }))],
    ['focus', input(deck({ ramp: 5, draw: 5 }), { focusLine: DRAW })],
    ['focus on a line in band', input(deck({ ramp: 5, draw: 5 }), { focusLine: 'lands' })],
    ['skipped', input(built, { skipped: [{ inId: 300 as CardId, outId: 2 as CardId }] })],
    ['kept', input(built, { protectedIds: [2 as CardId] })],
    ['not legal', input(built, { illegalIds: [built.cards[40]!.card.id] })],
    ['game changers', input(deck({ spell: (i) => (i >= 50 && i < 54 ? { gameChanger: true } : {}) }))],
    ['ignored', input(deck({ ramp: 5 }), { choices: { [RAMP]: 'ignore' } })],
  ];

  it.each(cases)('starts with the move nextFixMove offers: %s', (_, given) => {
    const move = nextFixMove(given);
    const browser = fixBrowser(given);
    if (!move) return expect(browser).toBeNull();
    expect(browser?.line).toBe(move.line);
    expect(browser?.out(0)?.id).toBe(move.out.id);
    expect(browser?.in(0, 0)?.id).toBe(move.in.id);
  });

  it('leaves out skipped pairs, and every pair it lists breaks no line', () => {
    const first = browseAll(fixBrowser(input(built))!);
    const skipped = first.flatMap((o) => o.ins.slice(0, 2).map((i) => ({ inId: i.id, outId: o.out.id })));
    const given = input(built, { skipped });
    const browser = fixBrowser(given)!;
    const listed = browseAll(browser).flatMap((o) => o.ins.map((i) => ({ line: browser.line, in: i, out: o.out })));
    expect(listed.length).toBeGreaterThan(0);
    const keys = listed.map((m) => `${m.in.id}>${m.out.id}`);
    for (const s of skipped) expect(keys).not.toContain(`${s.inId}>${s.outId}`);
    for (const move of listed) applied(given, [move]);
  });

  it('caps and dedupes both levels, and gives the same cards going back', () => {
    for (const [, given] of cases) {
      const browser = fixBrowser(given);
      if (!browser) continue;
      const outs = browseAll(browser);
      expect(outs.length).toBeLessThanOrEqual(MAX_FIX_OUT_OPTIONS);
      expect(new Set(outs.map((o) => o.out.id)).size).toBe(outs.length);
      for (const o of outs) {
        expect(o.ins.length).toBeLessThanOrEqual(MAX_FIX_IN_OPTIONS);
        expect(new Set(o.ins.map((i) => i.id)).size).toBe(o.ins.length);
      }
      expect(browseAll(browser)).toEqual(outs);
    }
    // A deck a little off has more pairs than the screen lists.
    const many = browseAll(fixBrowser(input(built))!);
    expect(many).toHaveLength(MAX_FIX_OUT_OPTIONS);
    expect(many[0]!.ins).toHaveLength(MAX_FIX_IN_OPTIONS);
  });
});
describe('power in Deck stats and Fix', () => {
  it('counts under as a warning without creating a Fix move', () => {
    const b = bracket({ chosen: 5, competitive: true, signals: { ...bracket().signals, powerBracket: 3 } });
    const given = input(deck(), { bracket: b });
    const report = gradeDeck(given.tally, targets, b);
    expect(report.bracket.state).toBe('under');
    expect(report.okCount).toBe(report.total - 1);
    expect(planFixes(given)).toEqual([]);
    expect(fixLines(given)).toEqual([]);
  });
  it('never reads Unlimited (5 without the Tournament switch) as under', () => {
    const b = bracket({ chosen: 5, signals: { ...bracket().signals, powerBracket: 3 } });
    expect(gradeDeck(input(deck(), { bracket: b }).tally, targets, b).bracket.state).toBe('ok');
  });
  it('checks cumulative power, including the second replacement at the boundary', () => {
    const given = input(deck({ ramp: 5 }));
    given.protectedIds = given.pool.deck.filter((c) => c.card.typeLine.includes('Land')).map((c) => c.card.id);
    given.pool.power = { cuts: { 2: 0, 3: 0.001, 4: 2 / SPELLS, 5: 0.8 }, rates: Object.fromEntries(ins.map((c) => [c.card.id, 1])) };
    const planned = planFixes(given);
    expect(planned).toHaveLength(1);
    expect(fixSelectionAllowed(given, planned)).toBe(true);
  });
  it('rechecks the remaining moves when a prerequisite fix is deselected', () => {
    const given = input(deck({ ramp: 5 }));
    const [first, second] = planFixes(given);
    if (!first || !second) throw Error('Expected two ramp moves');
    given.pool.power = { cuts: { 2: 0, 3: 0.001, 4: 2 / SPELLS, 5: 0.8 }, rates: { [first.out.id]: 1, [second.in.id]: 1 } };
    expect(fixSelectionAllowed(given, [first, second])).toBe(true);
    expect(fixSelectionAllowed(given, [second])).toBe(false);
  });
  it('allows corrective replacements from above the ceiling', () => {
    const given = input(deck({ ramp: 5 }));
    given.pool.power = { cuts: { 2: 0, 3: 0.1, 4: 0.2, 5: 0.8 }, rates: Object.fromEntries(given.pool.deck.map((c) => [c.card.id, 1])) };
    const moves = planFixes(given);
    expect(moves[0]?.line).toBe('bracket');
    expect(moves.length).toBeGreaterThan(1);
  });
});

/**
 * A deck at bracket 3 whose power reading is bracket 2: its one Game Changer, `gc`, is all that keeps it at 3, as with
 * the Lathril build where Preview fixes traded Bolas's Citadel for a Forest.
 */
describe('a move that would put a passing line off', () => {
  const read2 = bracket({ signals: { ...bracket().signals, powerBracket: 2 } });
  // It ramps, and ramp is at the top of its band in the decks that use it: it can only replace a ramp card.
  const gcIn = fixCard(summary(390, 'Changer In', 'Creature — Elf', { manaValue: 3, gameChanger: true }), 0.6, [RAMP]);
  const score = (given: FixInput, moves: readonly FixMove[]) => {
    const tally = buildTally([...given.tally.main.values()], given.tally.commanders);
    for (const move of moves) {
      const card = [...given.pool.ins, ...given.pool.deck].find((c) => c.card.id === move.in.id)!;
      applyCard(tally, toTallyCard(card.card, card.roles), 1);
      applyCard(tally, tally.main.get(move.out.id)!.card, -1);
    }
    return gradeDeck(tally, given.targets, given.bracket);
  };
  /** A deck with the named cards as its Game Changers, every other card kept but the ones `removable` picks. */
  function held(shape: DeckShape, gc: (ids: CardId[]) => CardId, removable: (ids: CardId[]) => CardId[]) {
    const plain = deck(shape);
    const idsWith = (role: string) => plain.cards.filter((c) => c.roles.includes(role)).map((c) => c.card.id);
    const draw = idsWith(DRAW);
    const changer = gc(draw);
    const built = deck({ ...shape, spell: (i) => (i + 1 === changer ? { gameChanger: true } : {}) });
    const open = new Set([changer, ...removable(draw)]);
    return { built, changer, protectedIds: built.cards.map((c) => c.card.id).filter((id) => !open.has(id)) };
  }
  const rampCard = deck({ ramp: 12 }).cards.find((c) => c.roles.includes(RAMP))!.card.id;

  it('takes the next weakest card rather than drop the deck below its bracket', () => {
    const plain = deck({ ramp: 7 });
    const weakest = 2 as CardId;
    expect(plain.cards.find((c) => c.card.id === weakest)?.roles).toEqual([]);
    const built = deck({ ramp: 7, spell: (i) => (i === 1 ? { gameChanger: true } : {}) });
    const given = input(built, { bracket: read2, protectedIds: [1 as CardId] });
    const moves = planFixes(given);
    expect(moves.map((m) => m.line)).toEqual([RAMP]);
    expect(moves[0]!.out.id).not.toBe(weakest);
    expect(score(given, moves).bracket.under).toBe(false);
    expect(score(given, moves).okCount).toBe(score(given, []).okCount + 1);
  });

  it('offers no plan that only trades one check for another', () => {
    const built = deck({ ramp: 7, spell: (i) => (i === 1 ? { gameChanger: true } : {}) });
    // Only the Game Changer may come out, and nothing could restore the bracket.
    const protectedIds = built.cards.map((c) => c.card.id).filter((id) => id !== 2);
    const given = input(built, { bracket: read2, protectedIds });
    expect(planFixes(given)).toEqual([]);
    expect(nextFixMove(given)).toBeNull();
    expect(fixLines(given)).toEqual([{ line: RAMP, gap: 1, blocked: 'noCardOut' }]);
  });

  it('offers no partial plan that passes nothing', () => {
    // Ramp is 5 against 10, and only one card can come out: one move passes nothing.
    const built = deck({ ramp: 5 });
    const protectedIds = built.cards.map((c) => c.card.id).filter((id) => id !== 2);
    const given = input(built, { protectedIds });
    expect(planFixes(given)).toEqual([]);
    // One by one it may still be made: the deck passes no fewer checks for it.
    expect(nextFixMove(given)?.line).toBe(RAMP);
  });

  it('breaks the bracket and brings it back with the next weakest card', () => {
    // Card draw is one over its band, and the only draw card free to leave is the Game Changer.
    const spare = rampCard;
    const { built, changer, protectedIds } = held(
      { draw: 13, ramp: 12 },
      (draw) => draw[0]!,
      () => [spare],
    );
    const given = input(built, { bracket: read2, protectedIds, pool: { ins: [...ins, gcIn], deck: built.cards } });
    const moves = planFixes(given);
    expect(moves.map((m) => [m.line, m.out.id])).toEqual([
      [DRAW, changer],
      [BRACKET_LINE, spare],
    ]);
    expect(moves[1]?.in.id).toBe(gcIn.card.id);
    const after = score(given, moves);
    expect(after.bracket.under).toBe(false);
    expect(after.okCount).toBe(score(given, []).okCount + 1);
    expect(fixSelectionAllowed(given, moves)).toBe(true);
    // One by one: the first trade says what the next one brings back.
    const browser = fixBrowser({ ...given, focusLine: DRAW })!;
    expect([browser.line, browser.out(0)?.id, browser.out(1), browser.restores]).toEqual([DRAW, changer, null, [BRACKET_LINE]]);
    expect(fixLines(given)).toEqual([{ line: DRAW, gap: 1, blocked: null }]);
    // Once the first trade is made, the deck is under its bracket and the next one brings it back.
    const tally = buildTally([...built.entries], built.tally.commanders);
    const first = moves[0]!;
    applyCard(tally, toTallyCard(first.in, rolesOf(given, first.in.id)), 1);
    applyCard(tally, tally.main.get(first.out.id)!.card, -1);
    const next = { ...given, tally, addedIds: [first.in.id], floorHeld: true, focusLine: BRACKET_LINE };
    expect(nextFixMove(next)).toEqual(moves[1]);
    expect(fixBrowser(next)?.restores).toEqual([]);
    // A deck that was under its bracket before Fix touched it is left there.
    expect(nextFixMove({ ...next, floorHeld: undefined })).toBeNull();
  });

  it('refuses a selection that passes fewer checks than the deck does now', () => {
    // Two over: one draw card leaves cleanly, then the Game Changer must, and the bracket is brought back.
    const { built, changer, protectedIds } = held(
      { draw: 14, ramp: 12 },
      (draw) => draw.at(-1)!,
      (draw) => [draw[0]!, rampCard],
    );
    const given = input(built, { bracket: read2, protectedIds, pool: { ins: [...ins, gcIn], deck: built.cards } });
    const moves = planFixes(given);
    expect(moves.map((m) => m.line)).toEqual([DRAW, DRAW, BRACKET_LINE]);
    expect(moves[1]?.out.id).toBe(changer);
    expect(score(given, moves).okCount).toBe(score(given, []).okCount + 1);
    expect(fixSelectionAllowed(given, moves)).toBe(true);
    // Without the clean move the line still misses and the bracket drops.
    expect(score(given, [moves[1]!]).okCount).toBeLessThan(score(given, []).okCount);
    expect(fixSelectionAllowed(given, [moves[1]!])).toBe(false);
    // Leaving out what brings the bracket back trades a check for a check: no fewer, so it may be applied.
    expect(fixSelectionAllowed(given, moves.slice(0, 2))).toBe(true);
  });

  it('plans the same from a copy of its input, as the web worker that runs it gets one', () => {
    const { built, protectedIds } = held(
      { draw: 14, ramp: 12 },
      (draw) => draw.at(-1)!,
      (draw) => [draw[0]!, rampCard],
    );
    const given = input(built, { bracket: read2, protectedIds, pool: { ins: [...ins, gcIn], deck: built.cards } });
    expect(planFixes(structuredClone(given))).toEqual(planFixes(given));
    expect(planFixes(given)).toHaveLength(3);
  });

  it('still takes out a card that breaks a rule where the bracket falls with it', () => {
    const built = deck({ ramp: 12, spell: (i) => (i === 1 ? { gameChanger: true } : {}) });
    const given = input(built, { bracket: read2, illegalIds: [2 as CardId] });
    expect(nextFixMove(given)).toMatchObject({ line: 'legal', out: { id: 2 } });
    // The plan applies nothing that costs a check, though: the player makes that trade knowingly.
    expect(planFixes(given)).toEqual([]);
    // The new Game Changer can't replace it (ramp is full), so the card goes first and the next trade takes a ramp card
    // out for the Game Changer, one by one as in the plan.
    const restoring = { ...given, pool: { ins: [...ins, gcIn], deck: built.cards } };
    expect(fixBrowser({ ...restoring, focusLine: 'legal' })?.restores).toEqual([BRACKET_LINE]);
    const moves = planFixes(restoring);
    expect(moves.map((m) => m.line)).toEqual(['legal', BRACKET_LINE]);
    expect(score(restoring, moves).bracket.under).toBe(false);
  });
});
