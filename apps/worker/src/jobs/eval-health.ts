import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseEvalConfig } from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { readSnapshot } from '../lib/eval-snapshot';
import {
  CATCHES_DAMAGE_MIN_SHARE,
  checkCorrelations,
  FAVOURS_UPGRADES_MIN_SHARE,
  HEALTH_CHECKS,
  healthReader,
  holdsUp,
  SAME_THING_MIN_CORRELATION,
  shareCell,
  testCheck,
  verdicts,
  type CheckCorrelation,
  type CheckKey,
  type CheckResult,
  type CheckValues,
  type CommanderPairs,
  type HealthPair,
  type TestsPassed,
  type Verdict,
} from './deck-health';
import { GAMES_PER_DECK } from './deck-sim';
import { landEntryOf, seedFor } from './eval-holdout';
import {
  checkSplit,
  DAMAGE_KINDS,
  DAMAGE_LABELS,
  damagedCopies,
  damagePools,
  findPrecons,
  illegalReason,
  loadPreconSets,
  testDeckOf,
  type DamageKind,
  type Precon,
  type PreconHalf,
} from './eval-precons';
import {
  commanderShares,
  FIT_PAIRS_PER_KIND,
  fitGroups,
  fitHealthScore,
  foldedShares,
  HEALTH_SCORE_VERSION,
  loadHealthScore,
  SCORE_DAMAGE_MIN_SHARE,
  SCORE_FOLDS,
  SCORE_UPGRADES_MIN_SHARE,
  scoreReader,
  scoreResult,
  UPGRADE_PAIR_COUNT,
  type HealthScoreFit,
  type HealthScoreRow,
  type ScoreResult,
} from './health-score';

/**
 * `cli eval:health` (T132), three runs over the precon commanders (`eval-precons.ts`):
 * - alone: every candidate deck-health check tested on the development half. Each deck (a stock list, players' upgraded
 *   versions of it) and each damaged copy is read by the checks; a check stays when it catches a kind of damage or
 *   favours upgraded decks over stock (`deck-health.ts`);
 * - `--fit`: the fitted score (`health-score.ts`) on the development half, judged by folds of commanders, and its row
 *   written to `eval-cache`;
 * - `--final --score row`: the final half, read once: the row against its bar and each kept check against the tests it
 *   passed on the development half. Nothing is fitted or chosen there, and a second run is refused.
 *
 * The reports hold shares and means only: no decklist, no deck's id and no fitted weight. A run reads one half; the other
 * half's commanders are left out before any of their decks is looked at.
 */

/** Where `--fit` writes a row and `--final` its result: one folder, so one place says whether the final half was read. */
const SCORE_DIR = path.join(DATA_DIR, 'eval-cache');
/** The half the checks and the score's weights are chosen on. The final half is read once, by `--final`. */
const CHOSEN_ON: PreconHalf = 'development';
/** The values file's shape; a file of another shape is refused. */
const VALUES_VERSION = 1;
/**
 * Games per damaged copy: a quarter of an intact deck's, so twice its noise. Damage moves a deck far more than an upgrade
 * does, and the extra noise can only pull a share toward an even split, against the check; it keeps the run under half
 * an hour where full games would take over an hour.
 */
const GAMES_PER_DAMAGED_COPY = GAMES_PER_DECK / 4;
/** Progress is logged every this many commanders. */
const PROGRESS_EVERY_COMMANDERS = 8;

/** Pairs of checks listed under the table, strongest correlation first: enough to see what nearly repeats what. */
const STRONGEST_SHOWN = 8;
const MS_PER_MINUTE = 60_000;

const SEED_SALT = 'health';
const count = (n: number) => n.toLocaleString('en-US');
const percent = (share: number) => `${(share * 100).toFixed(0)}%`;
const meanOf = (values: readonly number[]) => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);

export interface HealthRun {
  commanders: CommanderPairs[];
  /** Every intact deck's values: what the checks are compared on for saying the same thing. */
  intact: CheckValues[];
  /** Per commander, the stock list's values and the mean of its upgraded decks'. */
  levels: { stock: CheckValues; upgraded: CheckValues }[];
  decks: number;
  copies: Record<DamageKind, number>;
}

const meanValues = (decks: readonly CheckValues[]): CheckValues =>
  Object.fromEntries(HEALTH_CHECKS.map((check) => [check.key, meanOf(decks.map((deck) => deck[check.key]))])) as CheckValues;

/** The run's tables as the report shows them. */
export function healthTables(
  run: Pick<HealthRun, 'levels'>,
  results: readonly CheckResult[],
  verdict: readonly Verdict[],
  correlations: readonly CheckCorrelation[],
): string[] {
  const resultOf = new Map(results.map((r) => [r.key, r]));
  const verdictOf = new Map(verdict.map((v) => [v.key, v]));
  const figure = (n: number) => (Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2));
  const lines = [
    `| Check | Better | Stock | Upgraded | Upgraded reads better | ${DAMAGE_KINDS.map((kind) => `Intact over ${DAMAGE_LABELS[kind]}`).join(' | ')} | Verdict |`,
    `|---|---|---|---|---|${DAMAGE_KINDS.map(() => '---').join('|')}|---|`,
  ];
  for (const check of HEALTH_CHECKS) {
    const result = resultOf.get(check.key);
    if (!result) continue;
    lines.push(
      `| ${check.label} | ${check.better} | ${figure(meanOf(run.levels.map((l) => l.stock[check.key])))} | ` +
        `${figure(meanOf(run.levels.map((l) => l.upgraded[check.key])))} | ${shareCell(result.upgrades)} | ` +
        `${DAMAGE_KINDS.map((kind) => shareCell(result.damage[kind])).join(' | ')} | ${verdictOf.get(check.key)?.reason ?? ''} |`,
    );
  }
  const same = correlations.filter((c) => c.correlation >= SAME_THING_MIN_CORRELATION);
  const labelOf = (key: string) => HEALTH_CHECKS.find((check) => check.key === key)?.label ?? key;
  lines.push(
    '',
    same.length === 0
      ? `No two checks say the same thing (rank correlation ${SAME_THING_MIN_CORRELATION} or more across the intact decks).`
      : `Checks that say the same thing (rank correlation ${SAME_THING_MIN_CORRELATION} or more across the intact decks): ` +
          same.map((c) => `${labelOf(c.a)} and ${labelOf(c.b)} (${c.correlation.toFixed(2)})`).join('; ') +
          '.',
    '',
    'Strongest agreement between checks, each turned so that higher is better: ' +
      [...correlations]
        .sort((a, b) => Math.abs(b.correlation) - Math.abs(a.correlation))
        .slice(0, STRONGEST_SHOWN)
        .map((c) => `${labelOf(c.a)} and ${labelOf(c.b)} ${c.correlation.toFixed(2)}`)
        .join('; ') +
      '.',
  );
  return lines;
}

export interface HealthOptions {
  snapshotIn: string;
  setsFile: string;
  splitFile?: string;
  /** At most this many upgraded decks per commander, evenly spread; a timing run, said in the report. */
  perCommander?: number;
  /**
   * Where the development half's values are kept (`eval-cache`): read when the file is there, written when it isn't, so
   * the fits don't simulate the same games again. It holds commanders and check values, no deck's id.
   */
  valuesFile?: string;
}

/** One half's decks and damaged copies as the checks read them, with what they were read from. */
interface HealthValues {
  version: typeof VALUES_VERSION;
  half: PreconHalf;
  /** The snapshot's and the sets file's names. */
  snapshot: string;
  sets: string;
  takenAt: string;
  seed: number;
  resamples: number;
  games: number;
  damagedGames: number;
  perCommander: number | null;
  checks: CheckKey[];
  /** `checkSplit`'s line, when the run was checked against a saved split. */
  split: string | null;
  run: HealthRun;
}

/** Reads one half's decks and damaged copies through every check. */
function readPairs(
  precons: readonly Precon[],
  snapshot: ReturnType<typeof readSnapshot>,
  seed: number,
  perCommander: number | undefined,
): HealthRun {
  const { data, content } = snapshot;
  const entry = data.landEntry ?? landEntryOf(data, content.cardTags, content.tagIds);
  const read = healthReader({
    cards: data.cards,
    mana: data.mana,
    basics: data.basics,
    nonland: data.nonland,
    text: content.text,
    tapped: entry.tapped,
    tagIds: content.tagIds,
    cardTags: content.cardTags,
    keywords: content.keywords,
  });
  const poolFor = damagePools(data);
  const run: HealthRun = {
    commanders: [],
    intact: [],
    levels: [],
    decks: 0,
    copies: Object.fromEntries(DAMAGE_KINDS.map((kind) => [kind, 0])) as Record<DamageKind, number>,
  };
  const started = Date.now();
  for (const [at, precon] of precons.entries()) {
    const step = perCommander ? Math.max(1, Math.ceil(precon.upgraded.length / perCommander)) : 1;
    const upgraded = precon.upgraded.filter((_, i) => i % step === 0);
    const damage = Object.fromEntries(DAMAGE_KINDS.map((kind) => [kind, [] as HealthPair[]])) as Record<DamageKind, HealthPair[]>;
    const readDeck = (deck: Precon['stock']): CheckValues => {
      const intact = testDeckOf(deck, data);
      const values = read(intact, GAMES_PER_DECK, seedFor(seed, SEED_SALT, deck.id));
      run.decks++;
      run.intact.push(values);
      // A deck that isn't a legal 100 cards has no damaged copy of any kind.
      if (illegalReason(intact, data) === null)
        for (const [kind, copy] of damagedCopies(deck, precon, poolFor(precon.stock.identity), data, seed)) {
          if (!copy.ok) continue;
          run.copies[kind]++;
          damage[kind].push({
            favoured: values,
            other: read(copy.deck, GAMES_PER_DAMAGED_COPY, seedFor(seed, `${SEED_SALT}:${kind}`, deck.id)),
          });
        }
      return values;
    };
    const stock = readDeck(precon.stock);
    const ups = upgraded.map(readDeck);
    run.commanders.push({ key: precon.key, upgrades: ups.map((favoured) => ({ favoured, other: stock })), damage });
    run.levels.push({ stock, upgraded: meanValues(ups) });
    if ((at + 1) % PROGRESS_EVERY_COMMANDERS === 0 || at + 1 === precons.length)
      console.log(
        `eval:health: ${at + 1} of ${precons.length} commanders, ${count(run.decks)} decks, ${((Date.now() - started) / MS_PER_MINUTE).toFixed(1)} min.`,
      );
  }
  return run;
}

/** What a run asks of its values; a kept file read under anything else is refused. */
const askedOf = ({ snapshotIn, setsFile, perCommander }: HealthOptions, half: PreconHalf) => ({
  version: VALUES_VERSION as typeof VALUES_VERSION,
  half,
  snapshot: path.basename(snapshotIn),
  sets: path.basename(setsFile),
  games: GAMES_PER_DECK,
  damagedGames: GAMES_PER_DAMAGED_COPY,
  perCommander: perCommander ?? null,
  checks: HEALTH_CHECKS.map((check) => check.key),
});

/** Simulates one half of the snapshot's precon commanders. The other half's commanders go before any deck is read. */
function simulatedValues(snapshot: ReturnType<typeof readSnapshot>, options: HealthOptions, half: PreconHalf): HealthValues {
  const e = parseEvalConfig(snapshot.scoring.eval);
  const all = findPrecons(snapshot.data.decks, loadPreconSets(options.setsFile), snapshot.data);
  const split = options.splitFile ? checkSplit(all, options.splitFile) : null;
  const precons = all.filter((precon) => precon.half === half);
  console.log(`eval:health: ${precons.length} ${half} commanders of ${all.length}; the others are not read.`);
  return {
    ...askedOf(options, half),
    takenAt: snapshot.takenAt,
    seed: e.seed,
    resamples: e.bootstrapResamples,
    split,
    run: readPairs(precons, snapshot, e.seed, options.perCommander),
  };
}

/** The development half's values: from the kept file when it is there, else simulated and kept. */
function developmentValues(options: HealthOptions): HealthValues {
  const { valuesFile } = options;
  if (valuesFile && existsSync(valuesFile)) {
    const saved = JSON.parse(readFileSync(valuesFile, 'utf8')) as HealthValues;
    const differs = Object.entries(askedOf(options, CHOSEN_ON))
      .filter(([key, asked]) => JSON.stringify(saved[key as keyof HealthValues]) !== JSON.stringify(asked))
      .map(([key]) => key);
    if (differs.length > 0)
      throw new Error(
        `eval:health: ${path.basename(valuesFile)} was read with another ${differs.join(', ')}; name another file or delete it.`,
      );
    console.log(`eval:health: values from ${valuesFile}; no game is simulated.`);
    return saved;
  }
  const values = simulatedValues(readSnapshot(options.snapshotIn), options, CHOSEN_ON);
  if (valuesFile) {
    mkdirSync(path.dirname(valuesFile), { recursive: true });
    writeFileSync(valuesFile, JSON.stringify(values));
    console.log(`eval:health: values kept in ${valuesFile}.`);
  }
  return values;
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

function writeReport(name: string, lines: readonly string[]): string {
  const text = lines.join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  writeFileSync(file, text);
  console.log(text);
  console.log(`eval:health: report in ${file}`);
  return file;
}

/** What was read, as each report's first paragraph says it. */
const readLine = ({ takenAt, seed, half, run, perCommander }: HealthValues) =>
  `Snapshot of ${takenAt.slice(0, 10)}, seed ${seed}. ${count(run.commanders.length)} precon commanders of the ${half} half ` +
  `(no commander of the other half is read), ${count(run.decks)} decks (stock lists and players' upgraded versions), ` +
  `${DAMAGE_KINDS.map((kind) => `${count(run.copies[kind])} ${DAMAGE_LABELS[kind]}`).join(', ')} damaged copies.` +
  (perCommander ? ` A timing run: at most ${perCommander} upgraded decks per commander.` : '');

/** Runs the checks' tests on the development half and writes the report. Returns its path. */
export function evalHealth(options: HealthOptions): string {
  const values = developmentValues(options);
  const { run, seed, resamples, split } = values;
  const results = HEALTH_CHECKS.map((check) => testCheck(check, run.commanders, resamples, seed));
  const correlations = checkCorrelations(run.intact);
  const verdict = verdicts(results, correlations);
  const kept = verdict.filter((v) => v.kept).map((v) => HEALTH_CHECKS.find((check) => check.key === v.key)?.label ?? v.key);

  return writeReport(`health-${stamp()}`, [
    `# Deck-health checks: which of them work (${CHOSEN_ON} half)`,
    '',
    readLine(values),
    ...(split ? ['', `The ${split}`] : []),
    '',
    `Each deck plays ${count(GAMES_PER_DECK)} simulated games, each damaged copy ${count(GAMES_PER_DAMAGED_COPY)} (twice the noise; ` +
      'damage moves a deck far more than an upgrade does, and noise can only pull a share toward 50%). The simulation is a ' +
      "new one. The 2026-12-17 probe's first, crude simulation did read every commander, both halves, in one table of averages; " +
      'no check was chosen from it.',
    '',
    `A share is the mean over commanders (each commander's pairs averaged first, a tie counting half) with its 95% interval ` +
      `from ${resamples} resamples. A check stays when the intact deck reads better than a damaged copy in ` +
      `${percent(CATCHES_DAMAGE_MIN_SHARE)} of pairs or more for at least one kind of damage, or when the upgraded deck reads ` +
      `better than stock in ${percent(FAVOURS_UPGRADES_MIN_SHARE)} or more with the interval above 50%. Each check's better ` +
      'direction was named before the run. Stock and Upgraded are means over commanders. No check reads a play rate, a deck ' +
      "count or one of Build's targets.",
    '',
    `**Kept (${kept.length} of ${HEALTH_CHECKS.length}):** ${kept.join(', ') || 'none'}.`,
    '',
    ...healthTables(run, results, verdict, correlations),
    '',
  ]);
}

const labelOf = (key: CheckKey) => HEALTH_CHECKS.find((check) => check.key === key)?.label ?? key;
const passWord = (passes: boolean) => (passes ? 'passes' : 'misses');

/** The score against its bar, and each kind of damage beside it. */
export function scoreTable(result: ScoreResult): string[] {
  return [
    '| Pairs | The score picks the first deck | Bar | |',
    '|---|---|---|---|',
    `| Upgraded over stock | ${shareCell(result.upgrades)} | ${percent(SCORE_UPGRADES_MIN_SHARE)} | ${passWord(result.passesUpgrades)} |`,
    `| Intact over damaged, the kinds counted equally | ${shareCell(result.anyDamage)} | ${percent(SCORE_DAMAGE_MIN_SHARE)} | ${passWord(result.passesDamage)} |`,
    ...DAMAGE_KINDS.map((kind) => `| Intact over ${DAMAGE_LABELS[kind]} | ${shareCell(result.damage[kind])} | | |`),
  ];
}

/** How the score is made, in the words both of its reports use. No weight is ever written. */
const SCORE_WORDS =
  'The score is a weighted sum of the kept checks. The weights are fitted, none is set by hand: a conditional logit over ' +
  'pairs of decks, an upgraded deck over its stock list and an intact deck over its damaged copy for each kind of damage, ' +
  `at most ${FIT_PAIRS_PER_KIND} pairs per commander and kind, drawn by seed, an upgrade pair counting ${UPGRADE_PAIR_COUNT} times ` +
  'so that the two tests weigh the same. A check whose fitted weight runs against the ' +
  'direction it named is left out and the score fitted again, the worst first, so a better reading on a check never lowers ' +
  'the score. The weights are in no report.';

const BAR_WORDS =
  `The bar: the score picks the upgraded deck over stock in ${percent(SCORE_UPGRADES_MIN_SHARE)} of pairs or more, and the ` +
  `intact deck over a damaged copy in ${percent(SCORE_DAMAGE_MIN_SHARE)} or more with the five kinds of damage counted equally ` +
  "(per commander, the mean of its kinds' shares). Shares are means over commanders, a tie counting half, with 95% intervals.";

const testsOf = ({ key, favoursUpgrades, catches }: CheckResult): TestsPassed => ({ key, favoursUpgrades, catches });

/**
 * `--fit`: the score fitted on the development half and judged there by folds of commanders; its row goes to
 * `eval-cache/health-score-<stamp>.json`. Returns the report's path.
 */
export function fitHealth(options: HealthOptions): string {
  const values = developmentValues(options);
  const { run, seed, resamples, takenAt, perCommander } = values;
  const folded = foldedShares(run.commanders, seed);
  const byFolds = scoreResult(folded.shares, resamples, seed);
  const fit = fitHealthScore(fitGroups(run.commanders, seed));
  const at = stamp();
  const row: HealthScoreRow = {
    version: HEALTH_SCORE_VERSION,
    ...fit,
    fittedOn:
      `eval:health --fit, snapshot ${takenAt.slice(0, 10)}, ${run.commanders.length} ${CHOSEN_ON} commanders, ` +
      `at most ${FIT_PAIRS_PER_KIND} pairs per commander and kind, an upgrade pair counted ${UPGRADE_PAIR_COUNT} times`,
    takenAt,
    seed,
    perCommander,
    developmentTests: HEALTH_CHECKS.map((check) => testsOf(testCheck(check, run.commanders, resamples, seed))),
  };
  const rowFile = path.join(SCORE_DIR, `health-score-${at}.json`);
  mkdirSync(path.dirname(rowFile), { recursive: true });
  writeFileSync(rowFile, JSON.stringify(row, null, 2));

  const outIn = (fits: readonly HealthScoreFit[], key: CheckKey) => fits.filter((f) => f.leftOut.includes(key)).length;
  const foldNotes = HEALTH_CHECKS.map((check) => ({ label: check.label, folds: outIn(folded.fits, check.key) }))
    .filter((note) => note.folds > 0)
    .map((note) => `${note.label} in ${note.folds} of ${folded.fits.length}`);
  const clears = byFolds.passesUpgrades && byFolds.passesDamage;
  return writeReport(`health-score-${at}`, [
    `# Deck-health score: fitted on the ${CHOSEN_ON} half, judged by folds`,
    '',
    readLine(values),
    '',
    SCORE_WORDS,
    '',
    `The figures come from ${SCORE_FOLDS} folds by commander: each commander's pairs are judged by a score fitted on the other ` +
      "folds' commanders, direction rule included, never by one that saw them. All of a commander's pairs are judged, not only " +
      'those a fit draws.',
    '',
    BAR_WORDS,
    '',
    `**By folds the score ${clears ? 'clears' : 'misses'} its bar** (upgraded over stock ${passWord(byFolds.passesUpgrades)}, ` +
      `intact over damaged ${passWord(byFolds.passesDamage)}). The final half decides; this says what to expect there.`,
    '',
    ...scoreTable(byFolds),
    '',
    `The score fitted on every ${CHOSEN_ON} commander reads ${fit.checks.length} of the ${HEALTH_CHECKS.length} kept checks: ` +
      `${fit.checks.map(labelOf).join(', ')}.` +
      (fit.leftOut.length > 0
        ? ` Left out by the direction rule: ${fit.leftOut.map(labelOf).join(', ')}.`
        : ' The direction rule left none out.'),
    '',
    foldNotes.length > 0 ? `Left out in the folds' fits: ${foldNotes.join('; ')}.` : "The folds' fits left no check out.",
    '',
    `The row (version ${HEALTH_SCORE_VERSION}, the checks' names, the weights) is in ${rowFile}. The final half is judged with it, ` +
      'once: `eval:health --final --score <that file> --split <the saved split>`.' +
      (perCommander ? ' This row comes from a timing run and is refused there.' : ''),
    '',
  ]);
}

/** A kept check on the final half: its tests there, the tests it passed on the development half, and whether it holds. */
export interface FinalCheck {
  result: CheckResult;
  before: TestsPassed;
  holds: boolean;
}

/** The row and every kept check over one half's pairs. Nothing is fitted or chosen here. */
export function judgeHalf(
  commanders: readonly CommanderPairs[],
  row: HealthScoreRow,
  resamples: number,
  seed: number,
): { score: ScoreResult; checks: FinalCheck[] } {
  const scoreOf = scoreReader(row);
  const score = scoreResult(
    commanders.map((commander) => commanderShares(commander, scoreOf)),
    resamples,
    seed,
  );
  const checks = HEALTH_CHECKS.map((check) => {
    const result = testCheck(check, commanders, resamples, seed);
    const before = row.developmentTests.find((tests) => tests.key === check.key);
    if (!before) throw new Error(`eval:health: the score's row has no development tests for ${check.key}.`);
    return { result, before, holds: holdsUp(before, result) };
  });
  return { score, checks };
}

const testWords = ({ favoursUpgrades, catches }: TestsPassed) =>
  [
    ...(catches.length > 0 ? [`catches ${catches.map((kind) => DAMAGE_LABELS[kind]).join(', ')}`] : []),
    ...(favoursUpgrades ? ['favours upgrades'] : []),
  ].join('; ') || 'neither test';

/** A row per kept check: both tests on this half, what it passed on the development half, and whether it holds. */
export function finalCheckTable(checks: readonly FinalCheck[]): string[] {
  return [
    `| Check | Better | Upgraded reads better | ${DAMAGE_KINDS.map((kind) => `Intact over ${DAMAGE_LABELS[kind]}`).join(' | ')} | Passed on the ${CHOSEN_ON} half | Here |`,
    `|---|---|---|${DAMAGE_KINDS.map(() => '---').join('|')}|---|---|`,
    ...checks.map(({ result, before, holds }) => {
      const check = HEALTH_CHECKS.find((c) => c.key === result.key);
      return (
        `| ${check?.label ?? result.key} | ${check?.better ?? ''} | ${shareCell(result.upgrades)} | ` +
        `${DAMAGE_KINDS.map((kind) => shareCell(result.damage[kind])).join(' | ')} | ${testWords(before)} | ` +
        `${holds ? 'holds' : 'fails'}: ${testWords(result)} |`
      );
    }),
  ];
}

/** A final run's result is kept beside its row under this ending; while one is there the final half is not read again. */
const FINAL_RESULT_SUFFIX = '.final.json';
const finalFileOf = (scoreFile: string) => scoreFile.replace(/\.json$/, FINAL_RESULT_SUFFIX);

/**
 * The final run's result for a row, as `judgeFinal` kept it beside the row; null when the row was never judged there.
 * This reads the kept figures, never the final half itself.
 */
export function finalResultOf(scoreFile: string): ScoreResult | null {
  const finalFile = finalFileOf(scoreFile);
  if (finalFile === scoreFile || !existsSync(finalFile)) return null;
  return (JSON.parse(readFileSync(finalFile, 'utf8')) as { score: ScoreResult }).score;
}

/**
 * `--final --score row`: the final half, read once. The row and the kept checks were fixed on the development half;
 * this judges them and fits nothing. Returns the report's path.
 */
export function judgeFinal(options: HealthOptions & { scoreFile: string }): string {
  const { scoreFile, splitFile, perCommander, valuesFile } = options;
  const half: PreconHalf = 'final';
  if (perCommander !== undefined || valuesFile !== undefined)
    throw new Error('eval:health --final reads the whole final half, once: no --per-commander and no --values.');
  if (!splitFile)
    throw new Error('eval:health --final needs --split <the saved split>: its report names the split it was checked against.');
  const row = loadHealthScore(scoreFile);
  if (row.perCommander !== null) throw new Error("eval:health --final: the score's row comes from a timing run (--per-commander).");
  const finalFile = finalFileOf(scoreFile);
  if (finalFile === scoreFile) throw new Error('eval:health --final: --score names a .json row written by --fit.');
  // Read once means once: another row doesn't earn another look, and neither does a copy of the row in another folder.
  if (path.relative(SCORE_DIR, path.dirname(path.resolve(scoreFile))) !== '')
    throw new Error(`eval:health --final: --score names a row in ${SCORE_DIR}, where --fit writes it.`);
  const already = readdirSync(path.dirname(finalFile)).filter((name) => name.endsWith(FINAL_RESULT_SUFFIX));
  if (already.length > 0)
    throw new Error(`eval:health --final: the final half was already read; its result is in ${already.join(', ')} beside the row.`);
  const snapshot = readSnapshot(options.snapshotIn);
  const seed = parseEvalConfig(snapshot.scoring.eval).seed;
  if (snapshot.takenAt !== row.takenAt || seed !== row.seed)
    throw new Error("eval:health --final: the score's row was fitted on another snapshot or seed.");

  const values = simulatedValues(snapshot, options, half);
  const { run, resamples } = values;
  const judged = judgeHalf(run.commanders, row, resamples, seed);
  const passes = judged.score.passesUpgrades && judged.score.passesDamage;
  const held = judged.checks.filter((check) => check.holds).map((check) => labelOf(check.result.key));
  const failed = judged.checks.filter((check) => !check.holds).map((check) => labelOf(check.result.key));
  const at = stamp();
  const name = `health-final-${at}`;
  // The result is kept before the report is written: from here a second run is refused.
  writeFileSync(
    finalFile,
    JSON.stringify(
      { ranAt: at, report: `${name}.md`, half, commanders: run.commanders.length, decks: run.decks, copies: run.copies, ...judged },
      null,
      2,
    ),
  );
  return writeReport(name, [
    `# Deck-health score and checks: the ${half} half, read once`,
    '',
    readLine(values),
    '',
    `The ${values.split ?? ''}`,
    '',
    `This is the single run of the ${half} half. The score's row (${path.basename(scoreFile)}: ${row.fittedOn}) and the list of ` +
      `kept checks were fixed on the ${CHOSEN_ON} half before it; nothing here is fitted or chosen, and a second run, with this ` +
      'row or another, is refused.',
    '',
    '## The score',
    '',
    SCORE_WORDS,
    '',
    `It reads ${row.checks.length} of the ${HEALTH_CHECKS.length} kept checks: ${row.checks.map(labelOf).join(', ')}.` +
      (row.leftOut.length > 0 ? ` Left out by the direction rule: ${row.leftOut.map(labelOf).join(', ')}.` : ''),
    '',
    BAR_WORDS,
    '',
    `**The score ${passes ? 'passes' : 'misses'} its bar** (upgraded over stock ${passWord(judged.score.passesUpgrades)}, ` +
      `intact over damaged ${passWord(judged.score.passesDamage)}).`,
    '',
    ...scoreTable(judged.score),
    '',
    '## The kept checks',
    '',
    `Each check against its own tests, as on the ${CHOSEN_ON} half: it catches a kind of damage (the intact deck reads better ` +
      `in ${percent(CATCHES_DAMAGE_MIN_SHARE)} of pairs or more for at least one kind) or favours upgrades ` +
      `(${percent(FAVOURS_UPGRADES_MIN_SHARE)} or more, the interval above 50%). A check holds when it passes again a test it ` +
      `passed on the ${CHOSEN_ON} half; a test it only passes here doesn't count.`,
    '',
    `**Hold (${held.length} of ${judged.checks.length}):** ${held.join(', ') || 'none'}.` +
      (failed.length > 0 ? ` **Fail and are dropped:** ${failed.join(', ')}.` : ''),
    '',
    ...finalCheckTable(judged.checks),
    '',
  ]);
}
