import { describe, expect, it } from 'vitest';
import { parseBracketRules } from '@mtg/core/commander';
import { easeModelOf, easeGram, invertSpdInPlace, neighbourIndex } from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import {
  evalEaseModels,
  nearCopies,
  evalEaseContext,
  newEaseCoverage,
  reportEaseCoverage,
  easeCoverageCheck,
  withEaseCoverage,
  rankerExportDecision,
} from './eval-ease';
import { TOPDECK_SOURCE, type CatalogCard } from '../lib/corpus';
import {
  aggregate,
  buildCards,
  buildTraining,
  topdeckDecks,
  unreadCandidateKeys,
  type Data,
  type EvalDeck,
  type EvalSection,
} from './eval-holdout';

const DECKS = [
  [1, 2, 3, 4],
  [1, 2, 3, 5],
  [6, 7, 8, 9],
];
/** Jaccard at which 3 shared cards of 5 in all (0.6) count as a near copy. */
const JACCARD = 0.6;

describe('v4 candidate coverage', () => {
  const healthy = { own: 1, colour: 0, none: 0, neutral: 0 };
  const failed = { ...healthy, neutral: 1 };
  it('fails a passing holdout gate when the candidate has no model-backed reads', () => {
    const gate = { pass: true, difference: { mean: 1, low: 1, high: 1, halfWidth: 0 }, checks: [] };
    const result = withEaseCoverage(gate, undefined, easeCoverageCheck('Holdout', failed));
    expect(result.pass).toBe(false);
    expect(result.checks).toEqual([
      { name: 'EASE coverage', pass: false, detail: expect.stringContaining('FAIL: Every model read was neutral') },
    ]);
    expect(withEaseCoverage(gate, undefined)).toEqual(gate);
    expect(withEaseCoverage({ ...gate, pass: false }, easeCoverageCheck('Holdout', healthy)).pass).toBe(false);
  });
  it('blocks every ranker export after a failed Fit, including restored checkpoint counts', () => {
    const restored = structuredClone({ fitReads: failed, reads: healthy });
    const result = rankerExportDecision(restored.fitReads, restored.reads);
    expect(result.allowExport).toBe(false);
    expect(result.lines[0]).toMatch(/Fit EASE .*FAIL/);
    expect(rankerExportDecision(healthy, healthy).allowExport).toBe(true);
    expect(rankerExportDecision(healthy, newEaseCoverage()).allowExport).toBe(false);
    expect(rankerExportDecision(healthy, healthy, failed).allowExport).toBe(false);
  });
  function failedReport(reads: ReturnType<typeof newEaseCoverage>) {
    const previous = process.exitCode;
    try {
      process.exitCode = 0;
      const report = reportEaseCoverage('Add', reads);
      expect(process.exitCode).toBe(1);
      expect(report).toContain('none 1');
      return report;
    } finally {
      process.exitCode = previous;
    }
  }
  it('rejects missing models and all-neutral reads, but counts known sparse zeroes', () => {
    const reads = newEaseCoverage();
    evalEaseContext(null, [], [1], 1, 0.9, [], reads).input(1);
    expect(reads.none).toBe(1);
    expect(failedReport(reads)).toContain('FAIL: No model');
    const gram = easeGram(DECKS, { lambdaShare: 0.25, minSupport: 1, maxItems: 10 })!;
    invertSpdInPlace(gram.g, gram.n);
    const fitted = { model: easeModelOf(gram, gram.g), colour: false, copies: neighbourIndex(DECKS) };
    const context = evalEaseContext(fitted, [1], [99, 9], 1, 0.9, [], reads);
    context.input(99);
    expect(failedReport(reads)).toContain('FAIL: Every model read was neutral');
    expect(context.input(9)?.own).toBe(0);
    expect(reportEaseCoverage('Add', reads)).toContain('own 2, colour 0, none 1, neutral 1');
  });
});

describe('nearCopies', () => {
  const index = neighbourIndex(DECKS);

  it('finds the training decks at least that like the graded deck, and only those', () => {
    expect(nearCopies(index, [1, 2, 3, 4], JACCARD)).toEqual([
      [1, 2, 3, 4],
      [1, 2, 3, 5],
    ]);
  });

  it('finds none for a deck sharing too little', () => {
    expect(nearCopies(index, [1, 6, 10, 11], JACCARD)).toEqual([]);
  });

  it('finds a fallback model copy posted under a different commander key of the same identity', async () => {
    const identity = 2;
    const otherIdentity = 4;
    const decks = DECKS.map((cardIds, index): EvalDeck => ({
      id: String(index),
      source: 'archidekt',
      sourceDeckId: String(index),
      key: String(index),
      commanderIds: [index],
      identity: index < 2 ? identity : otherIdentity,
      month: '2026-06',
      cardIds,
      basicLands: 0,
      contentHash: String(index),
    }));
    const fit = evalEaseModels(
      {
        async fit(cards, options) {
          const gram = easeGram(cards, options);
          if (!gram) return null;
          invertSpdInPlace(gram.g, gram.n);
          return easeModelOf(gram, gram.g);
        },
      },
      new Map(decks.map((deck) => [deck.key, [deck]])),
      { lambdaShare: 0.25, minSupport: 1, maxItems: 8, minDecks: 2 },
    );

    const fallback = await fit(decks[0]!.key, identity);
    expect(fallback?.colour).toBe(true);
    const reads = newEaseCoverage();
    const context = evalEaseContext(fallback, [1], [2, 99], 1, 0.9, [], reads);
    const feature = context.input(2);
    expect(feature?.own).toBe(0);
    expect(feature?.colour).toBeGreaterThan(0);
    context.input(99);
    expect(reads).toEqual({ own: 0, colour: 2, none: 0, neutral: 1 });
    expect(reportEaseCoverage('Journey', reads)).toContain('colour 2');
    expect(nearCopies(fallback!.copies, DECKS[0]!, JACCARD)).toEqual(DECKS.slice(0, 2));
    expect(nearCopies(fallback!.copies, DECKS[2]!, JACCARD)).toEqual([]);
  });
});

describe('aggregate with the cedh group (T139)', () => {
  const BLUE = 2;
  const COMMANDER = 1;
  const CEDH_ONLY = 2;
  const RHYSTIC = 10;
  const PONDER = 11;
  const card = (id: number, canBeCommander = false): CatalogCard => ({
    id,
    name: `Card ${id}`,
    colorIdentity: BLUE,
    canBeCommander,
    legal: true,
    isBasicLand: false,
    slug: `card-${id}`,
    partnerKind: null,
    partnerQualifier: null,
    releaseMonth: '2020-01',
    manaValue: 1,
    isLand: false,
    statType: canBeCommander ? 'creature' : 'instant',
    gameChanger: false,
  });
  // Only what counting a deck reads.
  const data = {
    catalog: new Map([card(COMMANDER, true), card(CEDH_ONLY, true), card(RHYSTIC), card(PONDER)].map((c) => [c.id, c])),
    roles: new Map(),
    gameChangers: new Set(),
  } as unknown as Data;
  const brackets: BracketData = {
    rules: parseBracketRules({
      massLandDenialTagIds: [],
      extraTurnTagIds: [],
      massLandDenialFromBracket: 4,
      maxExtraTurnCards: {},
      extraTurnLoopResults: [],
      extraTurnLoopFromBracket: 4,
      gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
      categoryLimits: {},
      twoCardComboFromBracket: 1,
    }),
    cards: { massLandDenial: new Set(), extraTurns: new Set() },
    combosByCard: new Map(),
  };
  let nextId = 0;
  const deck = (source: string, commander: number, cardIds: number[]): EvalDeck => {
    nextId++;
    return {
      id: `${source}:${nextId}`,
      source,
      sourceDeckId: String(nextId),
      key: String(commander),
      commanderIds: [commander],
      identity: BLUE,
      month: '2026-06',
      cardIds,
      basicLands: 0,
      contentHash: `hash-${nextId}`,
    };
  };
  const players = [deck('archidekt', COMMANDER, [PONDER]), deck('archidekt', COMMANDER, [PONDER, RHYSTIC])];
  const tournament = [
    deck(TOPDECK_SOURCE, COMMANDER, [RHYSTIC]),
    deck(TOPDECK_SOURCE, COMMANDER, [RHYSTIC, PONDER]),
    deck(TOPDECK_SOURCE, CEDH_ONLY, [RHYSTIC]),
  ];

  it("adds TopDeck decks to their key's cedh group and nowhere else", () => {
    const without = aggregate(players, data, brackets).get(String(COMMANDER))!;
    const withCedh = aggregate(players, data, brackets, topdeckDecks([...players, ...tournament])).get(String(COMMANDER))!;
    expect(withCedh.decks).toBe(without.decks);
    expect(withCedh.bands.slice(0, 3)).toEqual(without.bands.slice(0, 3));
    expect(withCedh.cards).toEqual(without.cards);
    expect(withCedh.bands[3]).toBe(2);
    expect(withCedh.cedhCards).toEqual(
      new Map([
        [RHYSTIC, 2],
        [PONDER, 1],
      ]),
    );
  });

  it('counts a key only TopDeck decks lead nowhere, as the tally does', () => {
    const aggregates = aggregate(players, data, brackets, tournament);
    expect(aggregates.has(String(CEDH_ONLY))).toBe(false);
    const training = buildTraining(aggregates, data);
    expect(training.identityBands[BLUE]?.[3]).toBe(2);
    expect(training.globalBandDecks?.[3]).toBe(2);
  });
});

describe('buildCards (T144)', () => {
  const FOREST = 20;
  const DUAL = 21;
  const SPELL = 22;
  const row = (id: number, typeLine: string, isBasicLand = false) =>
    ({ summary: { id, name: `Card ${id}`, typeLine, manaCost: '', manaValue: 0 }, colorIdentity: 0, legal: true, isBasicLand }) as never;
  const data = {
    cards: new Map([
      [FOREST, row(FOREST, 'Basic Land — Forest', true)],
      [DUAL, row(DUAL, 'Land')],
      [SPELL, row(SPELL, 'Instant')],
    ]),
    basics: new Map([['G', row(FOREST, 'Basic Land — Forest', true)]]),
    mana: new Map([
      [FOREST, { producedMana: 'G' }],
      [DUAL, { producedMana: 'GU' }],
    ]),
  } as unknown as Pick<Data, 'cards' | 'basics' | 'mana'>;

  it('gives Build every card and basic land with the mana it makes', () => {
    const { cards, basics } = buildCards([DUAL, SPELL], data);
    expect(cards.get(DUAL)?.summary.producedMana).toBe('GU');
    expect(cards.get(FOREST)?.summary.producedMana).toBe('G');
    expect(basics.get('G')?.summary.producedMana).toBe('G');
    expect(cards.get(SPELL)?.summary.producedMana).toBeUndefined();
  });
});

describe('unreadCandidateKeys', () => {
  const quick = new Set<EvalSection>(['cuts', 'collection']);
  const gate = { scoring: { build: { pairGateBands: 'askedOrHigher', pairGateOwnPairs: true, pairGatePlayedMin: 0.01 } } };

  it('names the keys of a candidate that sets only Build-only keys in a run that builds nothing', () => {
    expect(unreadCandidateKeys(gate, quick)).toEqual(['pairGateBands', 'pairGateOwnPairs', 'pairGatePlayedMin']);
  });

  it('runs the candidate when the run builds', () => {
    expect(unreadCandidateKeys(gate, new Set<EvalSection>(['builds']))).toBeNull();
  });

  it('runs the candidate when it sets a Build key another part reads', () => {
    expect(unreadCandidateKeys({ scoring: { build: { pairGatePlayedMin: 0.01, colourSourceCaps: [null, 20] } } }, quick)).toBeNull();
  });

  it('runs the candidate when it sets anything outside scoring.build', () => {
    expect(unreadCandidateKeys({ ...gate, corpus: { countTopdeckDecks: true } }, quick)).toBeNull();
    expect(unreadCandidateKeys({ scoring: { ...gate.scoring, weights: {} } }, quick)).toBeNull();
  });

  it('runs an empty or malformed candidate, so the usual checks stop it', () => {
    expect(unreadCandidateKeys({ scoring: { build: {} } }, quick)).toBeNull();
    expect(unreadCandidateKeys(null, quick)).toBeNull();
    expect(unreadCandidateKeys({ scoring: { build: null } }, quick)).toBeNull();
  });
});
