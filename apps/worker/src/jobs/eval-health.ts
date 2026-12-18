import { mkdirSync, writeFileSync } from 'node:fs';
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
  SAME_THING_MIN_CORRELATION,
  testCheck,
  verdicts,
  type CheckCorrelation,
  type CheckResult,
  type CheckValues,
  type CommanderPairs,
  type HealthPair,
  type PairShare,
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

/**
 * `cli eval:health` (T132): every candidate deck-health check tested on the development half of the precon commanders.
 * Each deck (a stock list, players' upgraded versions of it) and each damaged copy is read by the checks; a check stays
 * when it catches a kind of damage or favours upgraded decks over stock (`deck-health.ts`). The report holds shares and
 * means only: no decklist, and no deck's id.
 *
 * The final half is not read here: its commanders are left out before any of their decks is looked at.
 */

/** The half the checks are chosen on. The final half is read once, by the fitted score's run. */
const TESTED_HALF: PreconHalf = 'development';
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
const shareCell = (share: PairShare) =>
  share.commanders === 0 ? 'none' : `${percent(share.mean)} (${percent(share.low)}–${percent(share.high)})`;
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
}

/** Reads the development half's decks and damaged copies through every check. */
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

/** Runs the checks' tests on the development half and writes the report. Returns its path. */
export function evalHealth({ snapshotIn, setsFile, splitFile, perCommander }: HealthOptions): string {
  const snapshot = readSnapshot(snapshotIn);
  const e = parseEvalConfig(snapshot.scoring.eval);
  const all = findPrecons(snapshot.data.decks, loadPreconSets(setsFile), snapshot.data);
  const split = splitFile ? checkSplit(all, splitFile) : null;
  // The other half's commanders go before any of their decks is read.
  const precons = all.filter((precon) => precon.half === TESTED_HALF);
  console.log(`eval:health: ${precons.length} ${TESTED_HALF} commanders of ${all.length}; the others are not read.`);
  const run = readPairs(precons, snapshot, e.seed, perCommander);
  const results = HEALTH_CHECKS.map((check) => testCheck(check, run.commanders, e.bootstrapResamples, e.seed));
  const correlations = checkCorrelations(run.intact);
  const verdict = verdicts(results, correlations);
  const kept = verdict.filter((v) => v.kept).map((v) => HEALTH_CHECKS.find((check) => check.key === v.key)?.label ?? v.key);

  const lines = [
    `# Deck-health checks: which of them work (${TESTED_HALF} half)`,
    '',
    `Snapshot of ${snapshot.takenAt.slice(0, 10)}, seed ${e.seed}. ${count(precons.length)} precon commanders of the ${TESTED_HALF} half ` +
      `(no commander of the other half is read), ${count(run.decks)} decks (stock lists and players' upgraded versions), ` +
      `${DAMAGE_KINDS.map((kind) => `${count(run.copies[kind])} ${DAMAGE_LABELS[kind]}`).join(', ')} damaged copies.` +
      (perCommander ? ` A timing run: at most ${perCommander} upgraded decks per commander.` : ''),
    ...(split ? ['', `The ${split}`] : []),
    '',
    `Each deck plays ${count(GAMES_PER_DECK)} simulated games, each damaged copy ${count(GAMES_PER_DAMAGED_COPY)} (twice the noise; ` +
      'damage moves a deck far more than an upgrade does, and noise can only pull a share toward 50%). The simulation is a ' +
      "new one. The 2026-12-17 probe's first, crude simulation did read every commander, both halves, in one table of averages; " +
      'no check was chosen from it.',
    '',
    `A share is the mean over commanders (each commander's pairs averaged first, a tie counting half) with its 95% interval ` +
      `from ${e.bootstrapResamples} resamples. A check stays when the intact deck reads better than a damaged copy in ` +
      `${percent(CATCHES_DAMAGE_MIN_SHARE)} of pairs or more for at least one kind of damage, or when the upgraded deck reads ` +
      `better than stock in ${percent(FAVOURS_UPGRADES_MIN_SHARE)} or more with the interval above 50%. Each check's better ` +
      'direction was named before the run. Stock and Upgraded are means over commanders. No check reads a play rate, a deck ' +
      "count or one of Build's targets.",
    '',
    `**Kept (${kept.length} of ${HEALTH_CHECKS.length}):** ${kept.join(', ') || 'none'}.`,
    '',
    ...healthTables(run, results, verdict, correlations),
    '',
  ];
  const text = lines.join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `health-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(file, text);
  console.log(text);
  console.log(`eval:health: report in ${file}`);
  return file;
}
