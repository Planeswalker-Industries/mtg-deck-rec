import { describe, expect, it } from 'vitest';
import type { CardId, DeckCombo, DeckIssue, StatTargets } from '../contract';
import { statChanges } from './change';
import { correctionReason, type CorrectionReasonInput, type ReasonCard } from './correction-reason';
import { BRACKET_LINE, buildTally, CURVE_LINE, gradeDeck, reportWithMoves, type BracketInput, type TallyCard } from './deck-tally';
import { LEGAL_LINE } from './fix';
import { impactLine, limitMoves, problemChange } from './impact';

const PROTECTION = 'protection-role';
const REMOVAL = 'removal-role';

const targets: StatTargets = {
  source: 'commander',
  label: 'Test decks',
  lands: 2,
  basicLands: 0,
  roles: [
    { roleId: PROTECTION, label: 'Protection', target: 6 },
    { roleId: REMOVAL, label: 'Removal', target: 2 },
  ],
  curve: [0, 0, 8, 0, 0, 1, 0, 0],
  types: [{ cardType: 'creature', label: 'Creatures', target: 1 }],
  colourSourceCap: null,
  bracketLimits: {
    massLandDenialFromBracket: 4,
    maxExtraTurnCards: { '1': 0, '2': 0, '3': 0 },
    extraTurnLoopResults: ['Infinite turns'],
    extraTurnLoopFromBracket: 4,
    gameChangerLimits: { '3': 0 },
    categoryLimits: { tutors: { '3': 0 } },
    twoCardComboFromBracket: 3,
    gameChangerCategories: [{ key: 'tutors', name: 'Tutors', cardIds: [3 as CardId] }],
  },
};

const card = (id: number, name: string, over: Partial<ReasonCard> = {}): ReasonCard => ({
  id: id as CardId,
  name,
  typeLine: 'Sorcery',
  manaValue: 5,
  manaCost: '',
  gameChanger: false,
  roles: [],
  ...over,
});

const PLAGUE = card(1, 'Pox Plague', { roles: [REMOVAL] });
const STUDY = card(2, 'Rhystic Study', { gameChanger: true, typeLine: 'Enchantment' });
const TUTOR = card(3, 'Demonic Tutor', { gameChanger: true });
const WARP = card(4, 'Time Warp');
const PLAIN = card(5, 'Divination', { roles: [REMOVAL] });
const PARTNER = card(6, 'Exquisite Blood');
const WIPE = card(7, 'Farewell', { roles: [REMOVAL] });
const SPIRIT = card(8, 'Selfless Spirit', { typeLine: 'Creature — Spirit', manaValue: 2, roles: [PROTECTION] });
const BEAR = card(9, 'Grizzly Bears', { typeLine: 'Creature — Bear', manaValue: 2 });

const combo: DeckCombo = {
  id: 'combo-1',
  url: 'https://commanderspellbook.com/combo/1/',
  results: ['Infinite life loss'],
  minBracket: 4,
  pieceIds: [PLAIN.id, PARTNER.id],
  alsoNeeded: [],
};

interface Setup {
  deck?: ReasonCard[];
  combos?: DeckCombo[];
  massLandDenial?: CardId[];
  extraTurns?: CardId[];
}

const signalsOf = ({ massLandDenial = [], extraTurns = [] }: Setup) => ({
  powerBracket: null,
  competitiveShare: null,
  liftIds: [],
  gameChangerCount: 0,
  gameChangerCategoryIds: {},
  massLandDenialIds: massLandDenial,
  extraTurnIds: extraTurns,
  comboBracket: null,
  extraTurnLoop: false,
});

const bracketOf = (setup: Setup): BracketInput => ({
  chosen: 3,
  signals: signalsOf(setup),
  combos: setup.combos ?? [],
  overBracketAdds: new Map(),
});

const tallyOf = (deck: readonly TallyCard[]) =>
  buildTally(
    deck.map((c) => ({ card: c, quantity: 1 })),
    [],
  );

function reason(line: string, outgoing: ReasonCard, incoming: ReasonCard, setup: Setup = {}, issues: DeckIssue[] = []) {
  const deck = setup.deck ?? [outgoing];
  const input: CorrectionReasonInput = {
    line,
    report: gradeDeck(tallyOf(deck), targets, bracketOf(setup)),
    outgoing,
    incoming,
    limits: targets.bracketLimits,
    signals: signalsOf(setup),
    issues,
    nameOf: (id) => deck.find((c) => c.id === id)?.name,
  };
  return correctionReason(input);
}

describe('correctionReason: the bracket', () => {
  it('names what the bracket code classes the card as, only for a limit the deck breaks', () => {
    expect(reason(BRACKET_LINE, PLAGUE, SPIRIT, { massLandDenial: [PLAGUE.id] })).toBe('Pox Plague is mass land denial.');
    expect(reason(BRACKET_LINE, STUDY, SPIRIT)).toBe('Rhystic Study is a Game Changer.');
    expect(reason(BRACKET_LINE, WARP, SPIRIT, { extraTurns: [WARP.id] })).toBe('Time Warp is an extra-turn card.');
    expect(reason(BRACKET_LINE, TUTOR, SPIRIT)).toBe('Demonic Tutor is a Game Changer and counts toward Tutors.');
    // Another card breaks the limit; this one counts toward none.
    expect(reason(BRACKET_LINE, PLAIN, SPIRIT, { deck: [PLAIN, STUDY] })).toBeNull();
  });

  it('names the listed combo the card is in when no limit is its own', () => {
    expect(reason(BRACKET_LINE, PLAIN, SPIRIT, { deck: [PLAIN, PARTNER], combos: [combo] })).toBe(
      'Divination is part of a combo with Exquisite Blood.',
    );
    // A combo the bracket allows, and one with a piece nothing can check, blame no one.
    expect(reason(BRACKET_LINE, PLAIN, SPIRIT, { deck: [PLAIN, PARTNER], combos: [{ ...combo, minBracket: 3 }] })).toBeNull();
    expect(reason(BRACKET_LINE, PLAIN, SPIRIT, { deck: [PLAIN, PARTNER], combos: [{ ...combo, alsoNeeded: ['a creature'] }] })).toBeNull();
  });

  it('blames no card when only the power reading is over', () => {
    expect(reason(BRACKET_LINE, PLAIN, SPIRIT)).toBeNull();
  });
});

describe('correctionReason: cards not legal here', () => {
  const issue = (code: DeckIssue['code'], extra: Partial<DeckIssue> = {}): DeckIssue => ({
    code,
    cardId: PLAIN.id,
    message: 'the validator says',
    ...extra,
  });

  it("says the validator's reason for that card in plain words", () => {
    expect(reason(LEGAL_LINE, PLAIN, SPIRIT, {}, [issue('OUTSIDE_COLOR_IDENTITY')])).toBe("Divination is outside your commander's colors.");
    expect(reason(LEGAL_LINE, PLAIN, SPIRIT, {}, [issue('OUTSIDE_COLOR_IDENTITY'), issue('NOT_LEGAL')])).toBe(
      "Divination isn't legal in Commander.",
    );
    expect(reason(LEGAL_LINE, PLAIN, SPIRIT, {}, [issue('SINGLETON_VIOLATION', { limit: 1 })])).toBe(
      'Your deck has more than 1 copy of Divination.',
    );
    expect(reason(LEGAL_LINE, PLAIN, SPIRIT, {}, [issue('COMPANION_CONDITION')])).toBe('the validator says');
    expect(reason(LEGAL_LINE, PLAIN, SPIRIT)).toBeNull();
  });
});

describe('correctionReason: a line and the curve', () => {
  const removal = [WIPE, PLAGUE, PLAIN, card(10, 'Doom Blade', { roles: [REMOVAL] })];

  it('blames the card going out for a line above its range, when it is counted there', () => {
    expect(reason(REMOVAL, WIPE, SPIRIT, { deck: removal })).toBe('Farewell counts toward Removal, which is above its range.');
    expect(reason(REMOVAL, BEAR, SPIRIT, { deck: [...removal, BEAR] })).toBeNull();
    const bears = [BEAR, SPIRIT, card(11, 'Runeclaw Bear', { typeLine: 'Creature — Bear' })];
    expect(reason('creature', BEAR, PLAIN, { deck: bears })).toBe('Grizzly Bears counts toward Creatures, which are above their range.');
  });

  it('names what the card coming in adds to a line below its range, and blames nothing on the one going out', () => {
    expect(reason(PROTECTION, PLAIN, SPIRIT)).toBe('Selfless Spirit counts toward Protection.');
    expect(reason(PROTECTION, PLAIN, BEAR)).toBeNull();
  });

  it("says what the mana value step holds against the average, the card going out's first", () => {
    // Twelve cards at 5 against one, none at 2 against eight: the curve is off.
    const heavy = Array.from({ length: 12 }, (_, i) => card(100 + i, `Big ${i}`));
    expect(reason(CURVE_LINE, heavy[0]!, SPIRIT, { deck: heavy })).toBe(
      'Big 0 has mana value 5: your deck has 12 cards at 5, the average is 1.',
    );
    const top = card(200, 'Omniscience', { manaValue: 10 });
    expect(reason(CURVE_LINE, top, SPIRIT, { deck: [...heavy, top] })).toBe(
      'Omniscience has mana value 10: your deck has 1 card at 7 or more, the average is 0.',
    );
    expect(reason(CURVE_LINE, PLAIN, card(201, 'Cantrip', { manaValue: 1 }))).toBeNull();
  });
});

describe('problemChange and the bar', () => {
  const setup: Setup = { massLandDenial: [PLAGUE.id] };
  const move = (deck: ReasonCard[], out: ReasonCard, into: ReasonCard, given = setup) => {
    const tally = tallyOf(deck);
    const before = gradeDeck(tally, targets, bracketOf(given));
    const after = reportWithMoves(tally, targets, bracketOf(given), {}, [{ in: into, out }]);
    return { before, after };
  };
  const problem = (line: string) => ({ line, illegal: { from: 0, to: 0 } });

  it('says the bracket is fixed only when the whole reading is in line', () => {
    const fixed = move([PLAGUE], PLAGUE, SPIRIT);
    expect(problemChange(problem(BRACKET_LINE), fixed.before, fixed.after)).toMatchObject({
      label: 'Bracket 3',
      from: 'Above',
      to: 'Within',
      words: 'Fixes it',
      short: 'Fixes bracket 3',
    });
    // The Game Changer stays: mass land denial mended is not the bracket kept.
    const half = move([PLAGUE, STUDY], PLAGUE, SPIRIT);
    expect(problemChange(problem(BRACKET_LINE), half.before, half.after)).toMatchObject({
      to: 'Above',
      words: 'Closer to bracket 3',
    });
    const none = move([PLAGUE, STUDY, PLAIN], PLAIN, SPIRIT);
    expect(problemChange(problem(BRACKET_LINE), none.before, none.after)).toMatchObject({
      words: 'Still above bracket 3',
      meaning: 'violation',
    });
  });

  it('lists the limits a move changes, one gone with its last card included', () => {
    const { before, after } = move([PLAGUE, STUDY], PLAGUE, TUTOR);
    expect(limitMoves(before.bracket, after.bracket)).toEqual([
      { key: 'gameChangers', label: 'Game Changers', from: 1, to: 2, meaning: 'further', words: 'Over the limit of 0' },
      { key: 'tutors', label: 'Tutors', from: 0, to: 1, meaning: 'violation', words: 'Over the limit of 0' },
      { key: 'massLandDenial', label: 'Mass land denial', from: 1, to: 0, meaning: 'restored', words: 'Within the limit of 0' },
    ]);
  });

  it('reads a line as fixed, closer or still off', () => {
    const closer = move([PLAIN], PLAIN, SPIRIT);
    expect(problemChange(problem(PROTECTION), closer.before, closer.after)).toMatchObject({
      label: 'Protection',
      from: 0,
      to: 1,
      words: 'Closer to the target range',
      short: 'Closer on Protection',
    });
    const fixed = move([WIPE, PLAGUE, PLAIN, BEAR], WIPE, SPIRIT, {});
    expect(problemChange(problem(REMOVAL), fixed.before, fixed.after)).toMatchObject({ words: 'Fixes it' });
    const same = move([PLAIN, BEAR], BEAR, WARP, {});
    expect(problemChange(problem(PROTECTION), same.before, same.after)).toMatchObject({ words: 'Still below the target range' });
  });

  it('counts the cards still not legal', () => {
    const { before, after } = move([PLAIN], PLAIN, SPIRIT, {});
    expect(problemChange({ line: LEGAL_LINE, illegal: { from: 1, to: 0 } }, before, after)).toMatchObject({ words: 'Fixes it' });
    expect(problemChange({ line: LEGAL_LINE, illegal: { from: 2, to: 1 } }, before, after)).toMatchObject({
      words: '1 still not legal',
      meaning: 'closer',
    });
  });

  it('puts the problem first on the bar, then what gets worse', () => {
    // Removal stays in its range without the Plague, so nothing else gets worse.
    const { before, after } = move([PLAGUE, WIPE, PLAIN], PLAGUE, SPIRIT);
    const changes = statChanges(before, after);
    const coverage = [{ key: 'broad' as const, from: 1, to: 0, lostLast: true, gainedFirst: false }];
    const said = (lost: typeof coverage) =>
      impactLine({ before, after, changes, coverage: lost, problem: problemChange(problem(BRACKET_LINE), before, after) });
    expect(said([])).toMatchObject({ text: 'Fixes bracket 3', full: 'If you swap: Fixes bracket 3.', meaning: 'restored' });
    expect(said(coverage).text).toMatch(/^Fixes bracket 3 · Removes your last /);
  });
});
