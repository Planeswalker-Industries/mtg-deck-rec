import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseBracketRules } from '@mtg/core/commander';
import {
  LEARNED_ADD_FEATURES_V2,
  LEARNED_ADD_FEATURES_V4,
  LEARNED_ADD_FEATURES_V5,
  sample,
  seededRandom,
  type LearnedRanker,
} from '@mtg/core/scoring';
import { TEST_CORPUS_SETTINGS, TEST_SCORING } from '../../../../packages/core/src/scoring/test-config';
import type { BracketData } from '../lib/bracket-data';
import { openProgress, type Progress } from '../lib/eval-progress';
import { SNAPSHOT_VERSION, type Snapshot } from '../lib/eval-snapshot';
import { runBracketBuilds } from './eval-bracket-builds';
import { ANSWER_TAG_IDS, EVAL_ONLY_TAG_IDS, SWEEPER_TAG_ID } from './eval-build-checklist';
import { CONDITIONAL_TAPLAND_TAG_ID, evalHoldout, TAPLAND_TAG_ID, type Data, type EvalDeck, type Settings } from './eval-holdout';
import { runRebuild, type RebuildInput } from './eval-rebuild';
import type { HealthScoreRow } from './health-score';

/**
 * The rebuild test, the bracket check and the holdout gate, run whole on a small made-up corpus: stopped after any part
 * and continued, each writes the report and the files beside it that an uninterrupted run writes.
 */

const { dataDir } = vi.hoisted(() => ({ dataDir: { path: '' } }));
vi.mock('../lib/config', () => ({
  get DATA_DIR() {
    return dataDir.path;
  },
}));

/** What the holdout, which opens its own progress, meets: where it saves, its code's hash, and what watches its parts. */
const { holdoutRun } = vi.hoisted(() => ({
  holdoutRun: { dir: '', code: 'a', watch: (progress: Progress): Progress => progress, mana: [] as object[] },
}));
vi.mock('../lib/eval-progress', async (original) => {
  const real = await original<typeof import('../lib/eval-progress')>();
  return {
    ...real,
    codeHash: () => holdoutRun.code,
    openProgress: (input: Parameters<typeof real.openProgress>[0]) =>
      input.dir ? real.openProgress(input) : holdoutRun.watch(real.openProgress({ ...input, dir: holdoutRun.dir })),
  };
});
/** No database: a snapshot without mana fields reads `holdoutRun.mana`. */
vi.mock('../lib/db', () => ({ connect: () => Object.assign(() => Promise.resolve(holdoutRun.mana), { end: () => Promise.resolve() }) }));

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

const FEATURES = { 2: LEARNED_ADD_FEATURES_V2, 4: LEARNED_ADD_FEATURES_V4, 5: LEARNED_ADD_FEATURES_V5 };
const learnedRow = (version: 2 | 4 | 5): LearnedRanker => {
  const features = [...FEATURES[version]];
  return {
    version,
    features,
    // Some of every kind of input, and enough of the pairs' that they decide cards.
    weights: features.map((name, i) => (name === 'pair affinity' ? 3 : ((i * 7) % 5) / 20)),
    mean: features.map(() => 0),
    scale: features.map(() => 1),
    calibration: { slope: 0.1, intercept: 0.4 },
    params: { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6, bandMatched: true },
    ...(version === 4 ? { ease: { ridgeShare: 0.25, maxItems: 100, minSupport: 2, minDecks: 30, links: 20, neutralQuantile: 0.9 } } : {}),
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

/** The holdout's month split: everything the corpus above holds is trained on, and these are graded. */
const SPLIT_MONTH = '2026-08';
const HELD_MONTH = '2026-09';
/** Under the v4 row's `minDecks`, so one commander borrows its colours' EASE model and the others fit their own. */
const SMALL_COMMANDER_DECKS = 20;
const smallKey = String(COMMANDERS.at(-1));
const newer = (decks: readonly EvalDeck[]) => decks.map((deck) => ({ ...deck, month: HELD_MONTH }));
const holdoutSnapshot = (over: Partial<Data> = {}): Snapshot => ({
  version: SNAPSHOT_VERSION,
  takenAt: '2026-12-15T00:00:00.000Z',
  remote: false,
  config: { ...TEST_CORPUS_SETTINGS, maxUnresolvedCards: 0, countTopdeckDecks: false },
  scoring: {
    ...scoring,
    learned: undefined,
    eval: {
      seed: 7,
      holdoutShare: 0.1,
      hiddenCards: 10,
      recallAt: 20,
      injectedCuts: 5,
      cutPrecisionAt: 5,
      bootstrapResamples: 20,
      minCommanders: COMMANDERS.length,
      stapleBaselineRate: 0.5,
      bucketMinDecks: [50, 10],
      // The last is over the v4 row's `minDecks`.
      simulatedDecks: [0, 5, 35],
      simulateFromDecks: 10,
      collectionExtraCards: 40,
      edhrecTop: 20,
    },
  },
  learnedRanker: learnedRow(2),
  pairs: settings.pairs,
  pairPoolDepth: settings.pairPoolDepth,
  data: {
    ...data,
    decks: [
      ...base.filter((deck) => deck.key !== smallKey),
      ...base.filter((deck) => deck.key === smallKey).slice(0, SMALL_COMMANDER_DECKS),
      ...topdeckBase,
      ...newer(heldOut),
      ...newer(decksOf(HELD_OUT_DECKS, 300, 'topdeck')),
    ],
    pages: new Map([
      [
        '1:0',
        {
          page: { deckCount: 500, floor: 0.01 },
          listings: new Map(SPELLS.slice(0, 40).map((id) => [id, { rate: (id % 9) / 10, potentialDecks: 500 }])),
        },
      ],
    ]),
    declaredBrackets: new Map(heldOut.map((deck) => [deck.id, 4])),
    ...over,
  },
  brackets,
  content: { tagIds: TAG_IDS, cardTags, text: new Map(), keywords: new Map() },
});

describe('a stopped holdout continued', { timeout: RUNS_TIMEOUT_MS }, () => {
  const inputFile = (name: string) => path.join(dataDir.path, name);
  const reportsDir = () => path.join(dataDir.path, 'reports');
  const writeSnapshot = (snapshot: Snapshot) => writeFileSync(inputFile('small.v3'), v8.serialize(snapshot));
  const writeCandidate = (candidate: object) => writeFileSync(inputFile('candidate.json'), JSON.stringify(candidate));
  /** A ranker with EASE, trained on more sources: the arms share neither training nor ranking. */
  const EASE_CANDIDATE = { scoring: { learned: learnedRow(4) }, corpus: { countTopdeckDecks: true } };
  /** Other weights on the same training: the arms share what the first one built. */
  const WEIGHTS_CANDIDATE = { scoring: { learned: { ...learnedRow(2), weights: learnedRow(2).weights.toReversed() } } };
  const progressFiles = () => (existsSync(holdoutRun.dir) ? readdirSync(holdoutRun.dir) : []);
  const logged = () => vi.mocked(console.log).mock.calls.flat().join('\n');

  /** Runs the holdout, killed as soon as `stopAfter` parts are finished (all of them: before its report): what it wrote and the parts it worked out. */
  async function holdout(over: Parameters<typeof evalHoldout>[0] = {}, stopAfter = Infinity) {
    const worked: string[] = [];
    let finished = 0;
    holdoutRun.watch = (progress) => ({
      ...progress,
      unit: (name, work) => {
        const value = progress.unit(name, () => (worked.push(name), work()));
        if (++finished === stopAfter) throw new Stopped();
        return value;
      },
    });
    rmSync(reportsDir(), { recursive: true, force: true });
    process.exitCode = undefined;
    vi.mocked(console.log).mockClear();
    const run = evalHoldout({
      snapshotIn: inputFile('small.v3'),
      candidatePath: inputFile('candidate.json'),
      timeSplit: true,
      snapshotMonth: SPLIT_MONTH,
      command: ['eval:holdout'],
      ...over,
    });
    if (stopAfter < Infinity) {
      await expect(run).rejects.toThrow(Stopped);
      expect(existsSync(reportsDir())).toBe(false);
      return { worked, report: '', json: '', exitCode: undefined };
    }
    await run;
    const [json, report] = readdirSync(reportsDir())
      .sort()
      .map((name) => readFileSync(path.join(reportsDir(), name), 'utf8'));
    return { worked, report: report!, json: json!, exitCode: process.exitCode };
  }
  /** The report, the JSON and the exit code, without the run's times and the resumed note. */
  const results = ({ report, json, exitCode }: Awaited<ReturnType<typeof holdout>>) => {
    const timeless = (text: string) =>
      text
        .replace(/ \*\*Resumed:\*\* .*? alone\./g, '')
        .replace(/Run \d{4}-[^ ]+Z:/g, 'Run:')
        .replace(/(Setup time|^Time): .*?\.(?=$|")/gm, '$1.');
    const parsed = JSON.parse(json) as { summaries: { ms?: unknown }[] };
    for (const summary of parsed.summaries) delete summary.ms;
    return { report: timeless(report), json: JSON.parse(timeless(JSON.stringify(parsed))) as unknown, exitCode };
  };

  let next = 0;
  const fresh = () => (holdoutRun.dir = path.join(dataDir.path, `holdout-${next++}`));
  beforeAll(() => writeSnapshot(holdoutSnapshot()));
  afterEach(() => {
    process.exitCode = undefined;
    holdoutRun.code = 'a';
  });

  /** Stops a run after every part of it in turn, and expects each continued one to write what `whole` holds. */
  async function expectContinued(over: Parameters<typeof evalHoldout>[0], whole: Awaited<ReturnType<typeof holdout>>) {
    for (let parts = 1; parts <= whole.worked.length; parts++) {
      fresh();
      expect((await holdout(over, parts)).worked).toEqual(whole.worked.slice(0, parts));
      const again = await holdout(over);
      expect(again.worked).toEqual(whole.worked.slice(parts));
      expect(again.report).toContain(`**Resumed:** ${parts} finished parts`);
      expect(results(again)).toEqual(results(whole));
      expect(progressFiles()).toEqual([]);
    }
  }
  const armMeans = ({ json }: { json: string }) =>
    (JSON.parse(json) as { summaries: { addRecall: { mean: number } }[] }).summaries.map((summary) => summary.addRecall.mean);

  it('an EASE candidate on more sources: the same, whichever part of either arm it stopped after', async () => {
    writeCandidate(EASE_CANDIDATE);
    fresh();
    const over = { only: ['cuts', 'collection', 'builds', 'repair', 'neighbours'] };
    const whole = await holdout(over);
    expect(whole.worked).toEqual(['today', 'candidate'].flatMap((arm) => COMMANDERS.map((id) => `${arm} ${id}`)));
    expect(progressFiles()).toEqual([]);
    expect(results(await holdout({ ...over, command: undefined }))).toEqual(results(whole));
    // The run holds what could go wrong: both kinds of EASE model, both trainings, the sections, and a verdict.
    expect(whole.report).toMatch(/EASE candidate reads: own [1-9]\d*, colour [1-9]/);
    expect(whole.report).toContain('topdeck 9)');
    for (const text of ['Neighbours (', 'Builds (3', 'Repair (', 'over 1 commanders with a page', '## Gate'])
      expect(whole.report).toContain(text);
    expect(whole.report).not.toContain('Repair (0');
    expect(new Set(armMeans(whole)).size).toBe(2);
    await expectContinued(over, whole);
  });

  it.each([
    ['on the same training', WEIGHTS_CANDIDATE],
    ['with EASE', EASE_CANDIDATE],
  ])('--full, a candidate %s: the same, among the commanders and among their simulations', async (_, candidate) => {
    writeCandidate(candidate);
    fresh();
    const whole = await holdout({ full: true });
    expect(whole.worked).toHaveLength(COMMANDERS.length * 4);
    expect(whole.report).toContain('Simulated:');
    expect(whole.report).toContain('still count in the colour baseline');
    // The v4 row alone reads EASE there: its colours' model at the two counts under its deck floor, more than its own.
    const reads = whole.report.match(/Simulated EASE: .* own (\d+), colour (\d+), none 0,/);
    if (candidate === EASE_CANDIDATE) {
      const [own, colour] = reads!.slice(1).map(Number);
      expect(own).toBeGreaterThan(0);
      expect(colour).toBeGreaterThan(own!);
    } else expect(reads).toBeNull();
    expect(new Set(armMeans(whole)).size).toBe(2);
    await expectContinued({ full: true }, whole);
  });

  it('works out a damaged part again, between saved ones', async () => {
    writeCandidate(EASE_CANDIDATE);
    fresh();
    const whole = await holdout();
    await holdout({}, whole.worked.length);
    const file = path.join(holdoutRun.dir, progressFiles()[0]!);
    const lines = readFileSync(file, 'utf8').split('\n');
    // The first line holds the inputs.
    for (const part of [1, 4]) lines[part + 1] = `${lines[part + 1]!.slice(0, -5)}AAAAA`;
    writeFileSync(file, lines.join('\n'));
    const again = await holdout();
    expect(again.worked).toEqual([whole.worked[1], whole.worked[4]]);
    expect(results(again)).toEqual(results(whole));
  });

  it('starts over when the candidate, the snapshot, the code or a flag changed, or when told to', async () => {
    writeCandidate(EASE_CANDIDATE);
    fresh();
    const { worked: parts } = await holdout();
    const stopLate = () => holdout({}, parts.length - 1);
    const expectStartedOver = async (why: string, over: Parameters<typeof evalHoldout>[0] = {}) => {
      const again = await holdout(over);
      expect(again.worked).toEqual(parts);
      expect(again.report).not.toContain('**Resumed:**');
      expect(logged()).toContain(why);
      return again;
    };

    await stopLate();
    writeCandidate(WEIGHTS_CANDIDATE);
    const changed = await expectStartedOver('starting over (changed since: --candidate');
    fresh();
    expect(results(await holdout())).toEqual(results(changed));

    await stopLate();
    writeSnapshot(holdoutSnapshot({ declaredBrackets: new Map() }));
    await expectStartedOver('starting over (changed since: --from');
    writeSnapshot(holdoutSnapshot());

    await stopLate();
    holdoutRun.code = 'b';
    await expectStartedOver('starting over (changed since: the evaluation code)');

    await stopLate();
    await expectStartedOver('starting over (--start-over)', { startOver: true });

    // The same command text, another option behind it.
    await stopLate();
    await expectStartedOver('starting over (changed since: the options)', { noHarm: true });

    await stopLate();
    await expectStartedOver('progress: saved as the run goes', { command: ['eval:holdout', '--no-harm'], noHarm: true });
  });

  it('reads an edit made to the candidate during the load as no part of this run', async () => {
    writeCandidate(EASE_CANDIDATE);
    fresh();
    const whole = await holdout();
    const run = holdout();
    writeCandidate(WEIGHTS_CANDIDATE);
    expect(results(await run)).toEqual(results(whole));
  });

  it('counts mana fields read from the local database among the inputs', async () => {
    writeCandidate(WEIGHTS_CANDIDATE);
    writeSnapshot(holdoutSnapshot({ mana: new Map() }));
    const manaRows = (letter: string) =>
      [...LANDS, PLAINS].map((id) => ({ id, produced_mana: [letter], fetchable_mana: null, fetchable_basic_only: null, layout: null }));
    fresh();
    const over = { only: ['builds'] };
    holdoutRun.mana = manaRows('W');
    await holdout(over, 2);
    // The same rows in another order are the same data.
    holdoutRun.mana = manaRows('W').toReversed();
    expect((await holdout(over, 2)).worked).toEqual([]);
    holdoutRun.mana = manaRows('U');
    expect((await holdout(over)).worked).toHaveLength(COMMANDERS.length * 2);
    expect(logged()).toContain("starting over (changed since: the local database's mana fields)");
    writeSnapshot(holdoutSnapshot());
  });

  it('saves nothing on the live database, and says so', async () => {
    fresh();
    await expect(evalHoldout({ command: ['eval:holdout'], startOver: true })).rejects.toThrow('--start-over goes with --from');
    vi.mocked(console.log).mockClear();
    // The stand-in database holds no settings: the run ends there, its notice given.
    await expect(evalHoldout({ command: ['eval:holdout'] })).rejects.toThrow();
    expect(logged()).toContain('progress: nothing is saved');
    expect(progressFiles()).toEqual([]);
  });
});
