import { bootstrapMean, type Interval } from '@mtg/core/scoring';
import { simDecks, simulate, type SimData, type SimOutcomes } from './deck-sim';
import { interactionReader } from './eval-build-checklist';
import type { Data } from './eval-holdout';
import { DAMAGE_KINDS, DAMAGE_LABELS, type DamageKind, type TestDeck } from './eval-precons';

/**
 * The deck-health checks (T132): what one deck reads on each candidate check, and the two tests a check has to pass to
 * stay. A check reads how a deck performs: its simulated opening turns (`deck-sim.ts`), how much its spells share a
 * theme, and what it can answer. None reads a play rate, a deck count or one of Build's targets, and `HealthData` has no
 * field that carries one.
 *
 * The tests, on precon commanders (`eval-precons.ts`), each commander counting once and a tie counting half:
 * - catches damage: the intact deck reads better than its damaged copy in `CATCHES_DAMAGE_MIN_SHARE` of pairs or more,
 *   for at least one kind of damage;
 * - favours upgrades: a player's upgraded deck reads better than the stock list in `FAVOURS_UPGRADES_MIN_SHARE` of pairs
 *   or more, with the interval over commanders above an even split.
 * A check that passes neither is dropped; of two that say the same thing, the better-tested one stays.
 */

/** A tag on fewer cards than this names a card or two, not a theme a deck can be built on. */
export const THEME_TAG_MIN_CARDS = 30;
/** A tag on more cards than this is what cards in general do (a creature, a triggered ability): sharing it says nothing. */
export const THEME_TAG_MAX_CARDS = 2500;

/** Catches damage: the intact deck reads better than its damaged copy at least this often (plan, owner 2026-12-17). */
export const CATCHES_DAMAGE_MIN_SHARE = 0.9;
/** Favours upgrades: the upgraded deck reads better than stock at least this often… */
export const FAVOURS_UPGRADES_MIN_SHARE = 0.55;
/** …and the interval over commanders lies above an even split. */
const EVEN_SPLIT = 0.5;
/** Two checks whose rank correlation across decks is this or more say the same thing: one of them stays. */
export const SAME_THING_MIN_CORRELATION = 0.9;

export interface HealthCheck {
  key: string;
  label: string;
  /** Which way is better, named before any test is run. */
  better: 'higher' | 'lower';
}

/**
 * The checks, frozen on the development half (2026-12-18): each one caught a kind of damage or favoured upgraded precons.
 * Directions were fixed before any test was run: a test never chooses one. "Permanent types answered" passed neither
 * test (nearly every deck answers all three) and left for `experiments/deck-health-t132/`.
 */
export const HEALTH_CHECKS = [
  { key: 'missedLandDrop', label: 'Missed land drop by turn 4', better: 'lower' },
  { key: 'colourTrouble', label: 'Colour trouble', better: 'lower' },
  { key: 'manaSpentBy3', label: 'Mana spent by turn 3', better: 'higher' },
  { key: 'manaSpentBy6', label: 'Mana spent by turn 6', better: 'higher' },
  { key: 'playBy2', label: 'A play by turn 2', better: 'higher' },
  { key: 'playBy3', label: 'A play by turn 3', better: 'higher' },
  { key: 'commanderTurn', label: 'Commander turn', better: 'lower' },
  { key: 'unspentMana', label: 'Unspent mana by turn 6', better: 'lower' },
  { key: 'theme', label: 'Shared theme', better: 'higher' },
  { key: 'instantAnswers', label: 'Instant-speed answers', better: 'higher' },
] as const satisfies readonly HealthCheck[];

export type CheckKey = (typeof HEALTH_CHECKS)[number]['key'];
export type CheckValues = Record<CheckKey, number>;

/**
 * What the checks read: the cards as the simulation reads them, which of them are spells, and the snapshot's functional
 * Tagger tags and keywords. No play rate, deck count, score or target.
 */
export type HealthData = SimData &
  Pick<Data, 'nonland'> & {
    /** Functional tag ids (uuid), by index (`SnapshotContent.tagIds`). */
    tagIds: readonly string[];
    /** Card id → functional tag indices, parents included. */
    cardTags: ReadonlyMap<number, readonly number[]>;
    /** Card id → Scryfall keywords, lower case. */
    keywords: ReadonlyMap<number, readonly string[]>;
  };

/**
 * How much a deck's spells share a theme: over every pair of its spells, the functional tags the two share, a rarer tag
 * counting more (the log of how few of the catalog's Commander-legal spells carry it). Tags outside
 * `THEME_TAG_MIN_CARDS`–`THEME_TAG_MAX_CARDS` count nothing. Rarity is read from the card catalog alone, never from decks.
 */
export function themeReader(data: Pick<HealthData, 'cards' | 'nonland' | 'cardTags'>): (cardIds: readonly number[]) => number {
  const carriers = new Map<number, number>();
  let spells = 0;
  for (const [id, card] of data.cards) {
    if (!card.legal || card.isBasicLand || !data.nonland.has(id)) continue;
    spells++;
    for (const tag of data.cardTags.get(id) ?? []) carriers.set(tag, (carriers.get(tag) ?? 0) + 1);
  }
  const weight = new Map<number, number>();
  for (const [tag, n] of carriers) if (n >= THEME_TAG_MIN_CARDS && n <= THEME_TAG_MAX_CARDS) weight.set(tag, Math.log(spells / n));
  const pairsOf = (n: number) => (n * (n - 1)) / 2;
  return (cardIds) => {
    const own = cardIds.filter((id) => data.nonland.has(id));
    if (own.length < 2) return 0;
    const held = new Map<number, number>();
    for (const id of own) for (const tag of data.cardTags.get(id) ?? []) if (weight.has(tag)) held.set(tag, (held.get(tag) ?? 0) + 1);
    let shared = 0;
    for (const [tag, n] of held) shared += pairsOf(n) * (weight.get(tag) ?? 0);
    return shared / pairsOf(own.length);
  };
}

/** A deck's answers that work at instant speed: its removal and counterspells that are instants or have flash (`interactionReader`). */
export function instantAnswersReader(
  data: Pick<HealthData, 'cards' | 'nonland' | 'cardTags' | 'tagIds' | 'keywords'>,
): (cardIds: readonly number[]) => number {
  const interactionOf = interactionReader({ data, cardTags: data.cardTags, tagIds: data.tagIds, keywords: data.keywords });
  return (cardIds) => cardIds.filter((id) => interactionOf(id).includes('instantSpeed')).length;
}

export type HealthDeck = Pick<TestDeck, 'commanderIds' | 'cardIds' | 'basics'>;

/**
 * Reads every check for a deck: `games` simulated games from `seed`, the theme of its spells, its answers.
 * The same deck, games and seed give the same values.
 */
export function healthReader(data: HealthData): (deck: HealthDeck, games: number, seed: number) => CheckValues {
  const toSim = simDecks(data);
  const themeOf = themeReader(data);
  const instantAnswersOf = instantAnswersReader(data);
  return (deck, games, seed) => {
    const outcomes: SimOutcomes = simulate(toSim(deck), games, seed);
    return { ...outcomes, theme: themeOf(deck.cardIds), instantAnswers: instantAnswersOf(deck.cardIds) };
  };
}

/** 1 when `a` reads better than `b` on the check, a half on a tie, 0 when worse. */
export function readsBetter(check: HealthCheck, a: number, b: number): number {
  if (a === b) return EVEN_SPLIT;
  return a > b === (check.better === 'higher') ? 1 : 0;
}

/** Two decks, the first of which should read better: an upgraded deck and its stock list, or a deck and its damaged copy. */
export interface HealthPair {
  favoured: CheckValues;
  other: CheckValues;
}

/** One precon commander's pairs. */
export interface CommanderPairs {
  key: string;
  /** Each upgraded deck against the stock list. */
  upgrades: HealthPair[];
  /** Each of the commander's decks against its damaged copy, per kind. */
  damage: Record<DamageKind, HealthPair[]>;
}

/** A share of pairs, as a mean over commanders with its interval, and how many commanders had a pair. */
export type PairShare = Interval & { commanders: number };

export interface CheckResult {
  key: CheckKey;
  /** The share of pairs where the upgraded deck reads better than stock. */
  upgrades: PairShare;
  /** The share of pairs where the intact deck reads better than its damaged copy, per kind. */
  damage: Record<DamageKind, PairShare>;
  favoursUpgrades: boolean;
  /** The kinds of damage it catches. */
  catches: DamageKind[];
}

const meanOf = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;

/** A share as a report's cell: the mean with its interval, or "none" without a pair. */
export const shareCell = (share: PairShare) => {
  const cell = (part: number) => `${(part * 100).toFixed(0)}%`;
  return share.commanders === 0 ? 'none' : `${cell(share.mean)} (${cell(share.low)}–${cell(share.high)})`;
};

/**
 * The share of pairs whose favoured deck reads better on `check`. `groups` holds each commander's pairs (or each
 * collection's): a group with a pair counts once, whatever its number of pairs.
 */
export function pairShare<K extends string>(
  check: HealthCheck & { key: K },
  groups: readonly (readonly { favoured: Readonly<Record<K, number>>; other: Readonly<Record<K, number>> }[])[],
  resamples: number,
  seed: number,
): PairShare {
  const shares = groups
    .filter((pairs) => pairs.length > 0)
    .map((pairs) => meanOf(pairs.map((pair) => readsBetter(check, pair.favoured[check.key], pair.other[check.key]))));
  return { ...bootstrapMean(shares, resamples, seed), commanders: shares.length };
}

/** Both tests for one check, over the commanders' pairs. */
export function testCheck(
  check: HealthCheck & { key: CheckKey },
  commanders: readonly CommanderPairs[],
  resamples: number,
  seed: number,
): CheckResult {
  const upgrades = pairShare(
    check,
    commanders.map((c) => c.upgrades),
    resamples,
    seed,
  );
  const damage = Object.fromEntries(
    DAMAGE_KINDS.map((kind) => [
      kind,
      pairShare(
        check,
        commanders.map((c) => c.damage[kind]),
        resamples,
        seed,
      ),
    ]),
  ) as Record<DamageKind, PairShare>;
  return {
    key: check.key,
    upgrades,
    damage,
    favoursUpgrades: upgrades.commanders > 0 && upgrades.mean >= FAVOURS_UPGRADES_MIN_SHARE && upgrades.low > EVEN_SPLIT,
    catches: DAMAGE_KINDS.filter((kind) => damage[kind].commanders > 0 && damage[kind].mean >= CATCHES_DAMAGE_MIN_SHARE),
  };
}

/** The tests a check passed on one half of the commanders. */
export type TestsPassed = Pick<CheckResult, 'key' | 'favoursUpgrades' | 'catches'>;

/**
 * Whether a kept check holds up on commanders it wasn't chosen on: it passes again a test it passed before (it favoured
 * upgrades and still does, or it caught a kind of damage and still catches one). A test it only passes now doesn't count.
 */
export function holdsUp(before: TestsPassed, after: TestsPassed): boolean {
  return (before.favoursUpgrades && after.favoursUpgrades) || (before.catches.length > 0 && after.catches.length > 0);
}

/** Each value's rank from 1, ties sharing the mean of their places. */
function ranks(values: readonly number[]): number[] {
  const order = values.map((_, i) => i).sort((a, b) => (values[a] ?? 0) - (values[b] ?? 0));
  const out = new Array<number>(values.length).fill(0);
  for (let start = 0; start < order.length;) {
    let end = start;
    while (end + 1 < order.length && values[order[end + 1] ?? 0] === values[order[start] ?? 0]) end++;
    const rank = (start + end) / 2 + 1;
    for (let i = start; i <= end; i++) out[order[i] ?? 0] = rank;
    start = end + 1;
  }
  return out;
}

/** Spearman's rank correlation of two lists of the same decks; 0 when either never varies. */
export function rankCorrelation(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) throw new Error('rank correlation needs the same decks in both lists');
  if (a.length === 0) return 0;
  const ra = ranks(a);
  const rb = ranks(b);
  const ma = meanOf(ra);
  const mb = meanOf(rb);
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < ra.length; i++) {
    const da = (ra[i] ?? 0) - ma;
    const db = (rb[i] ?? 0) - mb;
    cov += da * db;
    va += da * da;
    vb += db * db;
  }
  return va === 0 || vb === 0 ? 0 : cov / Math.sqrt(va * vb);
}

export interface CheckCorrelation {
  a: CheckKey;
  b: CheckKey;
  /** Positive when a deck that reads better on one reads better on the other. */
  correlation: number;
}

/**
 * The rank correlation of every two checks across `decks`, each check turned so that higher is better: two checks that
 * agree on which decks are better correlate positively, whichever way their numbers run.
 */
export function checkCorrelations(decks: readonly CheckValues[]): CheckCorrelation[] {
  const turned = new Map<CheckKey, number[]>(
    HEALTH_CHECKS.map((check) => [check.key, decks.map((deck) => (check.better === 'higher' ? deck[check.key] : -deck[check.key]))]),
  );
  const out: CheckCorrelation[] = [];
  for (let i = 0; i < HEALTH_CHECKS.length; i++)
    for (let j = i + 1; j < HEALTH_CHECKS.length; j++) {
      const a = HEALTH_CHECKS[i]?.key;
      const b = HEALTH_CHECKS[j]?.key;
      if (a === undefined || b === undefined) continue;
      out.push({ a, b, correlation: rankCorrelation(turned.get(a) ?? [], turned.get(b) ?? []) });
    }
  return out;
}

export interface Verdict {
  key: CheckKey;
  kept: boolean;
  /** What the check is good for, or why it goes. */
  reason: string;
}

const percent = (share: number) => `${Math.round(share * 100)}%`;
const labelOf = (key: CheckKey) => HEALTH_CHECKS.find((check) => check.key === key)?.label ?? key;

/** A check's best figure on either test: what decides between two checks that say the same thing and pass as many tests. */
const bestShare = (result: CheckResult) => Math.max(result.upgrades.mean, ...DAMAGE_KINDS.map((kind) => result.damage[kind].mean));
const testsPassed = (result: CheckResult) => Number(result.favoursUpgrades) + Number(result.catches.length > 0);

/**
 * The keep rule: a check stays when it catches a kind of damage or favours upgrades, unless a better-tested check
 * (more tests passed, then the higher best share) already says the same thing (`SAME_THING_MIN_CORRELATION`).
 */
export function verdicts(results: readonly CheckResult[], correlations: readonly CheckCorrelation[]): Verdict[] {
  const sameAs = (a: CheckKey, b: CheckKey) =>
    correlations.find((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a))?.correlation ?? 0;
  const out = new Map<CheckKey, Verdict>();
  const kept: CheckResult[] = [];
  const strongestFirst = [...results].sort((a, b) => testsPassed(b) - testsPassed(a) || bestShare(b) - bestShare(a));
  for (const result of strongestFirst) {
    const upgrades = `upgraded over stock ${percent(result.upgrades.mean)} (${percent(result.upgrades.low)}–${percent(result.upgrades.high)})`;
    if (testsPassed(result) === 0) {
      const best = [...DAMAGE_KINDS].sort((a, b) => result.damage[b].mean - result.damage[a].mean)[0];
      const damage = best ? `best damage caught ${percent(result.damage[best].mean)} (${DAMAGE_LABELS[best]})` : 'no damaged pair';
      out.set(result.key, { key: result.key, kept: false, reason: `Dropped: passes neither test; ${damage}, ${upgrades}.` });
      continue;
    }
    const good = [
      ...(result.catches.length > 0
        ? [`catches ${result.catches.map((kind) => `${DAMAGE_LABELS[kind]} (${percent(result.damage[kind].mean)})`).join(', ')}`]
        : []),
      ...(result.favoursUpgrades ? [`favours upgrades: ${upgrades}`] : []),
    ].join('; ');
    const twin = kept.find((other) => sameAs(result.key, other.key) >= SAME_THING_MIN_CORRELATION);
    if (twin) {
      out.set(result.key, {
        key: result.key,
        kept: false,
        reason: `Dropped: says the same as ${labelOf(twin.key)} (rank correlation ${sameAs(result.key, twin.key).toFixed(2)}), which tests better; it ${good}.`,
      });
      continue;
    }
    kept.push(result);
    out.set(result.key, { key: result.key, kept: true, reason: `Kept: ${good}.` });
  }
  return results.map((result) => out.get(result.key) ?? { key: result.key, kept: false, reason: 'Dropped: not tested.' });
}
