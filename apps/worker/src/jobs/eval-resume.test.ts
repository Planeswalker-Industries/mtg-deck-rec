import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseBracketRules } from '@mtg/core/commander';
import { LEARNED_ADD_FEATURES_V2, LEARNED_ADD_FEATURES_V5, sample, seededRandom, type LearnedRanker } from '@mtg/core/scoring';
import { TEST_CORPUS_SETTINGS, TEST_SCORING } from '../../../../packages/core/src/scoring/test-config';
import type { BracketData } from '../lib/bracket-data';
import { openProgress, type Progress } from '../lib/eval-progress';
import { runBracketBuilds } from './eval-bracket-builds';
import { ANSWER_TAG_IDS, EVAL_ONLY_TAG_IDS, SWEEPER_TAG_ID } from './eval-build-checklist';
import { CONDITIONAL_TAPLAND_TAG_ID, TAPLAND_TAG_ID, type Data, type EvalDeck, type Settings } from './eval-holdout';
import { runRebuild, type RebuildInput } from './eval-rebuild';
import type { HealthScoreRow } from './health-score';

/**
 * The rebuild test and the bracket check, run whole on a small made-up corpus: stopped after any part and continued,
 * each writes the report and the rows file an uninterrupted run writes.
 */

const { dataDir } = vi.hoisted(() => ({ dataDir: { path: '' } }));
vi.mock('../lib/config', () => ({
  get DATA_DIR() {
    return dataDir.path;
  },
}));

/** Few games a deck: what a build scores is not what is tested, only that it scores the same twice. */
vi.mock('./deck-sim', async (original) => ({ ...(await original<typeof import('./deck-sim')>()), GAMES_PER_DECK: 5 }));

const WHITE = 1;
const COMMANDERS = [1, 2, 3];
const SPELLS = Array.from({ length: 140 }, (_, i) => 10 + i);
const LANDS = Array.from({ length: 8 }, (_, i) => 200 + i);
const PLAINS = 900;
const TYPES = ['Creature — Human', 'Instant', 'Sorcery', 'Artifact', 'Enchantment'];
const TAG_IDS = [
  ...Object.values(ANSWER_TAG_IDS),
  EVAL_ONLY_TAG_IDS.tutor,
  EVAL_ONLY_TAG_IDS.landTutor,
  SWEEPER_TAG_ID,
  TAPLAND_TAG_ID,
  CONDITIONAL_TAPLAND_TAG_ID,
  'ramp',
];
const RAMP = 'ramp';
/** Just over the rebuild test's floor of base decks per commander. */
const BASE_DECKS = 52;
const HELD_OUT_DECKS = 2;
const SPELLS_PER_DECK = 62;
const BASICS_PER_DECK = 35;

const typeOf = (id: number) =>
  id === PLAINS ? 'Basic Land — Plains' : LANDS.includes(id) ? 'Land' : id < 10 ? 'Legendary Creature — Human' : TYPES[id % TYPES.length]!;
const manaValueOf = (id: number) => (id === PLAINS || LANDS.includes(id) ? 0 : 1 + (id % 6));
const ALL = [...COMMANDERS, ...SPELLS, ...LANDS, PLAINS];
const rankCard = (id: number) => ({
  summary: {
    id,
    name: `Card ${id}`,
    typeLine: typeOf(id),
    manaValue: manaValueOf(id),
    manaCost: manaValueOf(id) === 0 ? '' : manaValueOf(id) === 1 ? '{W}' : `{${manaValueOf(id) - 1}}{W}`,
    colorIdentity: ['W'],
    gameChanger: false,
    keywords: [],
    price: null,
  },
  colorIdentity: WHITE,
  legal: true,
  isBasicLand: id === PLAINS,
});
const catalogCard = (id: number) => ({
  id,
  name: `Card ${id}`,
  colorIdentity: WHITE,
  canBeCommander: id < 10,
  legal: true,
  isBasicLand: id === PLAINS,
  slug: `card-${id}`,
  partnerKind: null,
  partnerQualifier: null,
  releaseMonth: '2020-01',
  manaValue: manaValueOf(id),
  isLand: typeOf(id).includes('Land'),
  statType: typeOf(id).includes('Land') ? 'land' : typeOf(id).includes('Creature') ? 'creature' : typeOf(id).toLowerCase(),
  gameChanger: false,
});
const data = {
  catalog: new Map(ALL.map((id) => [id, catalogCard(id)])),
  cards: new Map(ALL.map((id) => [id, rankCard(id)])),
  nonland: new Set([...COMMANDERS, ...SPELLS]),
  gameChangers: new Set(),
  facts: new Map(ALL.map((id) => [id, { identity: WHITE, releaseMonth: '2020-01' }])),
  roles: new Map(SPELLS.filter((id) => id % 7 === 0).map((id) => [id, [RAMP]])),
  roleTargets: [{ roleId: RAMP, label: 'Ramp', target: 10 }],
  decks: [],
  pages: new Map(),
  edhrecMonth: null,
  declaredBrackets: new Map(),
  basics: new Map([['W', rankCard(PLAINS)]]),
  staples: new Map(),
  mana: new Map([...LANDS, PLAINS].map((id) => [id, { producedMana: 'W' }])),
  landEntry: { tapped: new Set([LANDS[0]]), mayTap: new Set() },
} as unknown as Data;
const cardTags = new Map(SPELLS.map((id) => [id, [id % TAG_IDS.length]]));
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

/** A commander's decks lean on one half or the other of its own third of the spells: cards of a half are played together. */
const deckOf = (commander: number, n: number, source = 'archidekt'): EvalDeck => {
  const random = seededRandom(commander * 1000 + n + (source === 'topdeck' ? 500 : 0));
  const half = SPELLS.filter((id) => id % COMMANDERS.length === commander - 1 && Math.floor(id / COMMANDERS.length) % 2 === n % 2);
  const spells = new Set([...sample(half, half.length - 2, random), ...sample(SPELLS, SPELLS.length, random)]);
  return {
    id: `${source}:${commander}-${n}`,
    source,
    sourceDeckId: `${commander}-${n}`,
    key: String(commander),
    commanderIds: [commander],
    identity: WHITE,
    month: '2026-08',
    cardIds: [...[...spells].slice(0, SPELLS_PER_DECK), ...sample(LANDS, 2, random)],
    basicLands: BASICS_PER_DECK,
    contentHash: `${source}${commander}-${n}`,
  };
};
const decksOf = (count: number, from: number, source?: string) =>
  COMMANDERS.flatMap((commander) => Array.from({ length: count }, (_, n) => deckOf(commander, from + n, source)));
const base = decksOf(BASE_DECKS, 0);
const heldOut = decksOf(HELD_OUT_DECKS, 100);
const topdeckBase = decksOf(3, 200, 'topdeck');

const learnedRow = (version: 2 | 5): LearnedRanker => {
  const features = version === 5 ? [...LEARNED_ADD_FEATURES_V5] : [...LEARNED_ADD_FEATURES_V2];
  return {
    version,
    features,
    // Some of every kind of input, and enough of the pairs' that they decide cards.
    weights: features.map((name, i) => (name === 'pair affinity' ? 3 : ((i * 7) % 5) / 20)),
    mean: features.map(() => 0),
    scale: features.map(() => 1),
    calibration: { slope: 0.1, intercept: 0.4 },
    params: { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6, bandMatched: true },
    fittedOn: `synthetic v${version}`,
  } as LearnedRanker;
};
const scoring = {
  ...TEST_SCORING,
  corpus: { ...TEST_SCORING.corpus, bandTargets: true, bandMatched: true },
  learned: learnedRow(2),
};
const settings = {
  pairs: { shrinkAlpha: 10, minSupport: 2, minShare: 0, liftFloor: 1.05, maxPartners: 50, globalMinDecks: 2 },
  corpus: TEST_CORPUS_SETTINGS,
  scoring,
  eval: { seed: 7, bootstrapResamples: 20 },
  pairPoolDepth: 500,
  sections: new Set(),
} as unknown as Settings;
/** Every grade input reads the card's id: any numbers do, the same ones each time. */
const gradeInputs = (id: number) => new Proxy({}, { get: () => (id % 11) / 11 }) as never;
const collection = (name: string, skip: number) => ({
  name,
  cardIds: [...COMMANDERS, ...SPELLS.filter((id) => id % skip !== 0), ...LANDS],
});
const collections = { takenAt: '2026-12-15T00:00:00.000Z', collections: [collection('hosted-1', 5), collection('hosted-2', 9)] };

const rebuildInput: RebuildInput = {
  data,
  brackets,
  base,
  topdeckBase,
  heldOut,
  settings,
  learnedScoring: scoring,
  cardTags,
  tagIds: TAG_IDS,
  collections,
  describe: 'Made-up decks.',
  final: false,
  live: true,
  keywords: new Map(),
  health: {
    row: {
      checks: ['manaSpentBy6', 'theme'],
      weights: [1, 0.3],
      mean: [0, 0],
      scale: [1, 1],
      fittedOn: 'made up',
    } as unknown as HealthScoreRow,
    rowName: 'score.json',
    trust: null,
    text: new Map(),
  },
  grade: { rows: [{ id: 'hu', label: 'HU', learned: learnedRow(5) }], inputsFor: () => gradeInputs },
};

class Stopped extends Error {}
/** The progress of a run that is killed as it starts the part after `parts` finished ones. */
const stoppedAfter = (progress: Progress, parts: number): Progress => {
  let begun = 0;
  return {
    ...progress,
    unit: (name, work) => {
      if (begun++ === parts) throw new Stopped();
      return progress.unit(name, work);
    },
  };
};
/** What a run leaves, but its times: the report, and the files beside it. */
const written = (file: string) => {
  const stem = path.basename(file, '.md').replace(/^bracket-builds-/, '');
  const beside = readdirSync(path.dirname(file))
    .filter((name) => name.includes(stem) && !name.endsWith('.md'))
    .map((name) => readFileSync(path.join(path.dirname(file), name), 'utf8'));
  return [readFileSync(file, 'utf8').replace(/^Time: .*$/m, ''), ...beside];
};

let next = 0;
/**
 * Stops a run once `parts` parts are saved (with every part saved: before its report counted), runs it again, and
 * expects the parts reused, the rest worked out and the files `whole` holds, then nothing left behind.
 */
function expectResumed(run: (progress: Progress) => string, whole: readonly string[], parts: number, of: number): void {
  const dir = path.join(dataDir.path, `progress-${next++}`);
  const open = () => openProgress({ command: ['test'], inputs: { code: 'a' }, dir, log: () => {} });
  const first = stoppedAfter(open(), parts);
  if (parts < of) expect(() => run(first)).toThrow(Stopped);
  else run(first);
  const again = open();
  expect(again.resumed?.units ?? 0).toBe(parts);
  let worked = 0;
  const counted: Progress = { ...again, unit: (name, work) => again.unit(name, () => (worked++, work())) };
  expect(written(run(counted))).toEqual(whole);
  expect(worked).toBe(of - parts);
  again.finish();
  expect(readdirSync(dir)).toEqual([]);
}

beforeAll(() => {
  dataDir.path = mkdtempSync(path.join(os.tmpdir(), 'eval-resume-'));
  mkdirSync(path.join(dataDir.path, 'reports'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => {
  vi.restoreAllMocks();
  rmSync(dataDir.path, { recursive: true, force: true });
});

/** Whole runs back to back: seconds alone, more beside other work on the machine. */
const RUNS_TIMEOUT_MS = 120_000;

describe('a stopped run continued', { timeout: RUNS_TIMEOUT_MS }, () => {
  const PARTS = COMMANDERS.length + collections.collections.length;

  it('--no-pairs: writes what an uninterrupted run writes, whichever part it stopped after', () => {
    const run = (progress?: Progress) => runRebuild({ ...rebuildInput, noPairs: true, ...(progress ? { progress } : {}) });
    const whole = written(run());
    // The runs hold what could go wrong: second readings by place, builds the pairs change, and real collections.
    expect(whole[0]).toContain('2 builds were read a second time');
    expect(whole[0]).toContain('0 have the same spells either way');
    expect((JSON.parse(whole[1]!) as { real: unknown[] }).real).not.toHaveLength(0);
    for (let parts = 0; parts <= PARTS; parts++) expectResumed(run, whole, parts, PARTS);
  });

  it('--grade-rows: the same, with a list of health rows per grade row', () => {
    const run = (progress?: Progress) => runRebuild({ ...rebuildInput, ...(progress ? { progress } : {}) });
    expectResumed(run, written(run()), COMMANDERS.length + 1, PARTS);
  });

  it('--bracket-builds: the same, among the builds and among the binders', () => {
    const run = (progress?: Progress) =>
      runBracketBuilds({
        data,
        brackets,
        base,
        heldOut,
        topdeckBase,
        topdeckHeldOut: [],
        settings,
        scoring,
        cardTags,
        tagIds: TAG_IDS,
        collection: new Set(collections.collections[0]!.cardIds),
        binders: [{ label: 'small binder', ids: new Set(collections.collections[1]!.cardIds) }],
        keywords: new Map(),
        also: ['Card 2'],
        playedMin: 0.01,
        playedBand: 'all',
        describe: 'Made-up decks.',
        ...(progress ? { progress } : {}),
      });
    const whole = written(run());
    // The report, the `also` panel's decklists and the checklist summary.
    expect(whole).toHaveLength(3);
    expectResumed(run, whole, COMMANDERS.length + 1, COMMANDERS.length * 2);
  });
});
