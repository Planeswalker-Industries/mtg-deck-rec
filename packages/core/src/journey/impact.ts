/**
 * The words and picks behind Deck impact, on Swap and on a correction: what a candidate would change if swapped in.
 * Everything here reads a preview (`reportWithMoves`), so it is worded as something that would happen, never as done.
 */
import type { CardSummary, CorpusEvidence } from '../contract';
import { limitOver, limitUseText, type BracketLimitUse } from '../formats/commander/bracket';
import { isFrontLand } from '../scoring/curve';
import { CURVE_LABEL, lineChange, shownCardsOff, type ChangeMeaning, type StatChange } from './change';
import { coverageWordsFor, type CoverageChange } from './coverage';
import { BRACKET_LINE, CURVE_LINE, type DeckStatsReport } from './deck-tally';
import { LEGAL_LINE } from './fix';
import { article } from './rules-text';

/** What a changed line says under its name. Nothing for a change with nothing to say. */
export const MEANING_WORDS: Readonly<Record<ChangeMeaning, string | null>> = {
  neutral: null,
  closer: 'Closer to the target range',
  restored: 'Back in the target range',
  below: 'Below the target range',
  above: 'Above the target range',
  further: 'Further from the target range',
  // Only the bracket is ever a violation, and it has words of its own (`bracketImpact`).
  violation: null,
};

/** A rate under this would round to "0%", which reads as nobody. */
const SMALLEST_SHOWN_RATE = 0.01;
const PERCENT = 100;
/** Money is compared to the cent. */
const CENTS_PER_USD = 100;

const count = (n: number) => n.toLocaleString('en-US');
const shareOfDecks = (rate: number) => (rate < SMALLEST_SHOWN_RATE ? 'under 1%' : `${Math.round(rate * PERCENT)}%`);

/**
 * How often decks play a card, naming which decks were counted (`CorpusEvidence.scope`, `pooled`, `limited`). A pooled
 * count is a weighted estimate, so it gives a share and no deck counts. `commanderName` is the commander's short name;
 * null when there is none to name.
 */
export function popularityText(evidence: CorpusEvidence | null, commanderName: string | null): string {
  if (!evidence) return 'No play data';
  if (evidence.limited) return 'Limited data';
  if (evidence.commanderDeckCount <= 0) return 'No play data';
  // Counted over every deck the card's own colours allow, which may be more colours than it shows or fewer than the deck's.
  if (evidence.scope === 'colors') return `In ${shareOfDecks(evidence.inclusionRate)} of decks that could play it`;
  const decks = (n: number) => {
    const word = n === 1 ? 'deck' : 'decks';
    return commanderName ? `${commanderName} ${word}` : `${word} with this commander`;
  };
  if (evidence.pooled) return `In about ${shareOfDecks(evidence.inclusionRate)} of ${decks(2)}, partner decks included`;
  return `In ${count(evidence.decksWith)} of ${count(evidence.commanderDeckCount)} ${decks(evidence.commanderDeckCount)}`;
}

/**
 * Whether two cards' play rates were counted over the same decks, so one can be called higher than the other: this
 * commander's, both pooled with partner decks or neither, with enough decks for each. A colours' rate is counted over
 * each card's own decks, so two of them never compare.
 */
export const comparablePlayRates = (a: CorpusEvidence | null, b: CorpusEvidence | null): boolean =>
  a?.scope === 'commander' && b?.scope === 'commander' && !a.limited && !b.limited && Boolean(a.pooled) === Boolean(b.pooled);

type ManaCard = Pick<CardSummary, 'typeLine' | 'manaValue'>;

/** The two printed mana values, when they differ and neither card is a land (a land isn't cast). */
export function manaValueChange(outgoing: ManaCard, incoming: ManaCard): { from: number; to: number } | null {
  if (isFrontLand(outgoing.typeLine) || isFrontLand(incoming.typeLine)) return null;
  return outgoing.manaValue === incoming.manaValue ? null : { from: outgoing.manaValue, to: incoming.manaValue };
}

export interface PriceDifference {
  /** How far apart the two prices are, never negative. */
  usd: number;
  /** Which way the incoming card's price goes. */
  direction: 'more' | 'less' | 'same';
}

/** The incoming card's price against the outgoing one's; null when either is unknown, which is not $0. */
export function priceDifference(outUsd: number | undefined, inUsd: number | undefined): PriceDifference | null {
  if (outUsd === undefined || inUsd === undefined) return null;
  const cents = Math.round((inUsd - outUsd) * CENTS_PER_USD);
  return { usd: Math.abs(cents) / CENTS_PER_USD, direction: cents > 0 ? 'more' : cents < 0 ? 'less' : 'same' };
}

type BracketStanding = DeckStatsReport['bracket'];

export interface LimitNote {
  key: string;
  meaning: 'violation' | 'further' | 'closer' | 'restored';
  text: string;
}

export interface BracketImpact {
  /** Where the deck would stand: what the row's icon shows. */
  state: BracketStanding['state'];
  /** What the swap does to that; neutral when it changes nothing. */
  meaning: ChangeMeaning;
  /** Against the bracket asked, never the estimate as a number. */
  text: string;
  /** The limits the swap would move, on a deck that would be over its bracket. */
  limits: LimitNote[];
}

/** The limits a swap moves on a deck that ends up over. A deck can already be over and still break one more. */
function limitNotes(before: BracketStanding, after: BracketStanding): LimitNote[] {
  const wasOver = before.state === 'over';
  const was = new Map(before.limits.map((use) => [use.key, use]));
  const note = (use: BracketLimitUse, meaning: LimitNote['meaning'], lead: string): LimitNote => ({
    key: use.key,
    meaning,
    text: wasOver ? `${lead}: ${limitUseText(use)}` : limitUseText(use),
  });
  const notes = after.limits.flatMap((use): LimitNote[] => {
    const prev = was.get(use.key);
    if (!prev || !limitOver(prev)) return limitOver(use) ? [note(use, 'violation', 'Breaks another limit')] : [];
    if (!limitOver(use)) return [note(use, 'restored', 'Back within a limit')];
    if (use.count > prev.count) return [note(use, 'further', 'Further over a limit')];
    return use.count < prev.count ? [note(use, 'closer', 'Closer to a limit')] : [];
  });
  // A limit whose row is gone with its last card (mass land denial, extra turns) was mended too.
  const kept = new Set(after.limits.map((use) => use.key));
  const gone = before.limits.filter((use) => limitOver(use) && !kept.has(use.key));
  return [...notes, ...gone.map((use) => note({ ...use, count: 0 }, 'restored', 'Back within a limit'))];
}

function bracketText(before: BracketStanding, after: BracketStanding): string {
  const chosen = after.chosen;
  if (after.state === 'over') return before.state === 'over' ? `Still over bracket ${chosen}` : `Goes over bracket ${chosen}`;
  if (after.state === 'under') return before.state === 'under' ? `Still under bracket ${chosen}` : `Drops under bracket ${chosen}`;
  if (before.state === 'ok') return `Bracket ${chosen} kept`;
  return before.state === 'over' ? `Back within bracket ${chosen}` : `Now fits bracket ${chosen}`;
}

function bracketMeaning(before: BracketStanding, after: BracketStanding, limits: readonly LimitNote[]): ChangeMeaning {
  const has = (meaning: LimitNote['meaning']) => limits.some((l) => l.meaning === meaning);
  if (after.state === 'ok') return before.state === 'ok' ? 'neutral' : 'restored';
  if (after.state === 'over') {
    if (before.state !== 'over' || has('violation')) return 'violation';
    if (after.estimate !== before.estimate) return after.estimate < before.estimate ? 'closer' : 'further';
    if (has('further')) return 'further';
    return has('closer') || has('restored') ? 'closer' : 'neutral';
  }
  if (before.state !== 'under') return 'further';
  if (after.estimate === before.estimate) return 'neutral';
  return after.estimate > before.estimate ? 'closer' : 'further';
}

export function bracketImpact(before: BracketStanding, after: BracketStanding): BracketImpact {
  const limits = after.state === 'over' ? limitNotes(before, after) : [];
  return { state: after.state, meaning: bracketMeaning(before, after, limits), text: bracketText(before, after), limits };
}

/** A correction's problem: the line it works on, and the cards that may not be in the deck, now and with the move. */
export interface CorrectionProblem {
  line: string;
  illegal: { from: number; to: number };
}

/** The problem as it stands against how the move would leave it: Deck impact's first row. */
export interface ProblemChange {
  line: string;
  label: string;
  /** A count, or where the deck stands against its bracket in a word. */
  from: number | string;
  to: number | string;
  /** Set when what the line needs moves too (colour rows), as on `StatChange`. */
  target?: { from: number; to: number };
  meaning: ChangeMeaning;
  /** Under the row. "Fixes it" only where the whole line, or the whole bracket reading, is in line afterwards. */
  words: string;
  /** The same for the phone's bar, which has no row to name the problem. */
  short: string;
}

const FIXES = 'Fixes it';
const STANDING: Readonly<Record<BracketStanding['state'], string>> = { over: 'Above', under: 'Under', ok: 'Within' };
const NOT_LEGAL_LABEL = 'Cards not legal here';

function bracketProblem(before: BracketStanding, after: BracketStanding): Omit<ProblemChange, 'line'> {
  const chosen = after.chosen;
  const row = { label: `Bracket ${chosen}`, from: STANDING[before.state], to: STANDING[after.state] };
  if (after.state === 'ok') return { ...row, meaning: 'restored', words: FIXES, short: `Fixes bracket ${chosen}` };
  if (after.state === 'under') {
    return { ...row, meaning: 'further', words: `No longer above, but under bracket ${chosen}`, short: `Drops under bracket ${chosen}` };
  }
  // One limit mended is not the bracket kept: still over says so, however much nearer it is.
  const closer = bracketImpact(before, after).meaning === 'closer';
  const words = closer ? `Closer to bracket ${chosen}` : `Still above bracket ${chosen}`;
  return { ...row, meaning: closer ? 'closer' : 'violation', words, short: words };
}

function curveProblem(before: DeckStatsReport['curve'], after: DeckStatsReport['curve']): Omit<ProblemChange, 'line'> {
  const row = { label: CURVE_LABEL, from: shownCardsOff(before), to: shownCardsOff(after) };
  if (after.ok) return { ...row, meaning: 'restored', words: FIXES, short: 'Fixes the mana curve' };
  return row.to < row.from
    ? { ...row, meaning: 'closer', words: 'Closer to the target', short: 'Closer on the mana curve' }
    : { ...row, meaning: 'neutral', words: 'No closer to the target', short: 'Mana curve still off' };
}

function statProblem(line: string, before: DeckStatsReport, after: DeckStatsReport): Omit<ProblemChange, 'line'> | null {
  const was = before.stats.find((s) => s.key === line);
  if (!was) return null;
  const will = after.stats.find((s) => s.key === line);
  // A colour row goes with the last card that needed the colour.
  const needs = will && will.target !== was.target ? { target: { from: was.target, to: will.target } } : {};
  const row = { label: was.label, from: was.value, to: will?.value ?? was.value, ...needs };
  if (!will || will.ok) return { ...row, meaning: 'restored', words: FIXES, short: `Fixes ${was.label}` };
  const meaning = lineChange(was, will)?.meaning;
  if (meaning === 'closer') return { ...row, meaning, words: 'Closer to the target range', short: `Closer on ${was.label}` };
  if (meaning === 'further') {
    return { ...row, meaning, words: 'Further from the target range', short: `${was.label} further off` };
  }
  const side = will.group !== 'colours' && will.value > will.target ? 'above' : 'below';
  return { ...row, meaning: 'neutral', words: `Still ${side} the target range`, short: `${was.label} still ${side} range` };
}

function legalProblem({ from, to }: CorrectionProblem['illegal']): Omit<ProblemChange, 'line'> {
  const row = { label: NOT_LEGAL_LABEL, from, to };
  if (to === 0) return { ...row, meaning: 'restored', words: FIXES, short: 'Fixes legality' };
  const words = `${to} still not legal`;
  return { ...row, meaning: to < from ? 'closer' : 'neutral', words, short: words };
}

/** What a move would do to the problem its correction was opened for; null for a line the deck has no reading of. */
export function problemChange(problem: CorrectionProblem, before: DeckStatsReport, after: DeckStatsReport): ProblemChange | null {
  const { line } = problem;
  const change =
    line === BRACKET_LINE
      ? bracketProblem(before.bracket, after.bracket)
      : line === CURVE_LINE
        ? curveProblem(before.curve, after.curve)
        : line === LEGAL_LINE
          ? legalProblem(problem.illegal)
          : statProblem(line, before, after);
  return change && { line, ...change };
}

export interface LimitMove {
  key: string;
  label: string;
  from: number;
  to: number;
  meaning: ChangeMeaning;
  words: string | null;
}

function limitMeaning({ limit }: BracketLimitUse, from: number, to: number): ChangeMeaning {
  if (limit === null) return 'neutral';
  if (to <= limit) return from > limit ? 'restored' : 'neutral';
  if (from <= limit) return 'violation';
  return to > from ? 'further' : 'closer';
}

/** The bracket limits whose counts a move changes, a limit whose row goes with its last card included. */
export function limitMoves(before: BracketStanding, after: BracketStanding): LimitMove[] {
  const was = new Map(before.limits.map((use) => [use.key, use]));
  const will = new Map(after.limits.map((use) => [use.key, use]));
  // The deck's order after the move, then the rows that went.
  return [...new Set([...will.keys(), ...was.keys()])].flatMap((key) => {
    const use = will.get(key) ?? was.get(key)!;
    const from = was.get(key)?.count ?? 0;
    const to = will.get(key)?.count ?? 0;
    if (from === to) return [];
    const meaning = limitMeaning(use, from, to);
    const words =
      meaning === 'neutral' ? null : meaning === 'restored' ? `Within the limit of ${use.limit}` : `Over the limit of ${use.limit}`;
    return [{ key, label: use.label, from, to, meaning, words }];
  });
}

/** Whether the score ("17 of 17 checks") would read differently. */
export const checksMoved = (before: DeckStatsReport, after: DeckStatsReport): boolean =>
  before.okCount !== after.okCount || before.total !== after.total;

/** "a 1-damage", "a -4/-4": how a sweeper is described when it is the only one left; null without a fixed number. */
function onlySweeper(only: NonNullable<CoverageChange['stays']>['only']): string | null {
  const magnitude = only?.kind === 'damage' ? only.magnitude : null;
  if (!magnitude || magnitude.upTo || magnitude.amount === 'variable' || only?.shrinks === 'toughness') return null;
  const words = only?.shrinks ? `-${magnitude.amount}/-${magnitude.amount}` : `${magnitude.amount}-damage`;
  return article(words);
}

/** What losing the last of a row comes to: a few words for the phone's bar, and the sentence. */
function loss({ key, stays }: CoverageChange): { short: string; sentence: string } {
  const one = coverageWordsFor(key).one;
  const short = `Removes your last ${one}`;
  const sentence = `This removes your last ${one}.`;
  if (!stays) return { short, sentence };
  const only = onlySweeper(stays.only);
  if (only !== null) return { short: `Only ${only} sweeper left`, sentence: `You'll have only ${only} sweeper left.` };
  const others = stays.count === 1 ? 'card stays' : 'cards stay';
  return { short, sentence: `${sentence} ${stays.count} other mass removal ${others}.` };
}

/** What a coverage count's move is worth saying: the last one lost, or the first one gained. */
export function coverageWords(change: CoverageChange): string | null {
  if (change.lostLast) return loss(change).sentence;
  if (!change.gainedFirst) return null;
  // Short of a board wipe, a first is told as the job it is the first of.
  const key = change.key === 'broad' || change.key === 'targetedRemoval' ? change.key : 'massRemoval';
  return `Your first ${coverageWordsFor(key).one}.`;
}

/** What is known of a swap. Both reports are null for a deck with no stat targets, which still has its coverage. */
export interface ImpactInput {
  before: DeckStatsReport | null;
  after: DeckStatsReport | null;
  /** `statChanges(before, after)`. */
  changes: readonly StatChange[];
  /** `coverageChanges` for the same swap; null while the cards' tags aren't loaded, which claims nothing. */
  coverage: readonly CoverageChange[] | null;
  /** A correction's problem, as the move would leave it; absent on Swap. */
  problem?: ProblemChange | null;
}

export interface ImpactData extends ImpactInput {
  before: DeckStatsReport;
  after: DeckStatsReport;
}

/** Whether no check would read differently: no line, no score and nothing about the bracket. */
function checksUnchanged({ before, after, changes }: ImpactData): boolean {
  const bracket = bracketImpact(before.bracket, after.bracket);
  return (
    changes.every((c) => c.key === BRACKET_LINE) &&
    !checksMoved(before, after) &&
    bracket.meaning === 'neutral' &&
    bracket.limits.length === 0
  );
}

/**
 * Whether it is known that no deck stat would move at all, coverage counts included. Coverage that isn't loaded is not
 * known to stand still: the swap may take the last board wipe.
 */
export const statsUnchanged = (data: ImpactData): boolean => data.coverage?.length === 0 && checksUnchanged(data);

/** Deck impact's line about what stands still, or about there being nothing to measure; null when its rows say enough. */
export function statsNote({ before, after, changes, coverage }: ImpactInput): string | null {
  if (!before || !after) return coverage && coverage.length > 0 ? null : 'There are no deck stats to compare.';
  const data = { before, after, changes, coverage };
  if (statsUnchanged(data)) return 'Your deck stats stay the same.';
  return coverage === null && checksUnchanged(data) ? 'The checks stay the same.' : null;
}

export interface ImpactLine {
  meaning: ChangeMeaning;
  /** Which way the count moves, for an arrow. */
  direction: 'up' | 'down' | 'none';
  /** Short enough for the phone's docked bar. */
  text: string;
  /** The whole sentence, for a screen reader. */
  full: string;
}

/** The end of the short line after a stat's name. */
const LINE_TAGS: Partial<Record<ChangeMeaning, string>> = {
  below: 'below range',
  above: 'above range',
  further: 'further off',
  restored: 'back in range',
  closer: 'closer',
};

const PREVIEW_LEAD = 'If you swap:';

/** The line for a deck with no stats to read. */
const NO_STATS_LINE: ImpactLine = {
  meaning: 'neutral',
  direction: 'none',
  text: 'No deck stats to compare',
  full: 'No deck stats to compare for this swap.',
};

function lostLine(coverage: ImpactInput['coverage']): ImpactLine | null {
  const change = coverage?.find((c) => c.lostLast);
  if (!change) return null;
  const { short, sentence } = loss(change);
  return {
    meaning: 'further',
    direction: 'down',
    text: short,
    full: `${PREVIEW_LEAD} ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`,
  };
}

const bracketLine = (meaning: ChangeMeaning, text: string): ImpactLine => ({
  meaning,
  direction: 'none',
  text,
  full: `${PREVIEW_LEAD} ${text}.`,
});

function statLine(change: StatChange): ImpactLine {
  const moved = change.to !== change.from;
  const direction = change.to > change.from ? 'up' : change.to < change.from ? 'down' : 'none';
  // The curve counts cards out of place, which a bare pair of numbers would not say.
  const numbers = moved && change.key !== CURVE_LINE;
  const name = numbers ? `${change.label} ${change.from} → ${change.to},` : change.label;
  const said = numbers ? `${change.label} ${change.from} to ${change.to},` : `${change.label},`;
  const words = MEANING_WORDS[change.meaning]?.toLowerCase() ?? '';
  return {
    meaning: change.meaning,
    direction,
    text: `${name} ${LINE_TAGS[change.meaning] ?? ''}`,
    full: `${PREVIEW_LEAD} ${said} ${words}.`,
  };
}

/** The bracket line's words: a green arrow beside "Still over" would read as a contradiction, so it says which way. */
const bracketWords = (bracket: BracketImpact, chosen: number) =>
  bracket.meaning === 'closer' ? `Closer to bracket ${chosen}` : bracket.text;

function violationLine({ before, after }: ImpactData): ImpactLine | null {
  const bracket = bracketImpact(before.bracket, after.bracket);
  if (bracket.meaning !== 'violation') return null;
  const wasOver = before.bracket.state === 'over';
  const line = bracketLine('violation', wasOver ? 'Breaks another bracket limit' : bracket.text);
  // The screen reader also hears which limits; a deck already over is told by those alone.
  const limits = bracket.limits.filter((l) => l.meaning === 'violation').map((l) => `${l.text}.`);
  if (limits.length === 0) return line;
  return { ...line, full: wasOver ? `${PREVIEW_LEAD} ${limits.join(' ')}` : `${line.full} ${limits.join(' ')}` };
}

const statAt = (changes: readonly StatChange[], meaning: ChangeMeaning): ImpactLine | null => {
  const change = changes.find((c) => c.key !== BRACKET_LINE && c.meaning === meaning);
  return change ? statLine(change) : null;
};

const bracketAt = ({ before, after }: ImpactData, meaning: ChangeMeaning): ImpactLine | null => {
  const bracket = bracketImpact(before.bracket, after.bracket);
  return bracket.meaning === meaning ? bracketLine(meaning, bracketWords(bracket, after.bracket.chosen)) : null;
};

/** What a swap makes worse, the first of: the bracket broken, a line below its range, a coverage lost, a line above. */
const worseLine = (data: ImpactData): ImpactLine | null =>
  violationLine(data) ?? statAt(data.changes, 'below') ?? lostLine(data.coverage) ?? statAt(data.changes, 'above');

/**
 * A correction's line: what the move would do to its problem, then what it would make worse elsewhere. The problem's own
 * line and, for a bracket problem, the bracket are said by the first part.
 */
function correctionLine(problem: ProblemChange, input: ImpactData): ImpactLine {
  const rest = {
    ...input,
    before: problem.line === BRACKET_LINE ? { ...input.before, bracket: input.after.bracket } : input.before,
    changes: input.changes.filter((c) => c.key !== problem.line),
  };
  const worse = worseLine(rest);
  const [from, to] = [Number(problem.from), Number(problem.to)];
  return {
    meaning: problem.meaning,
    direction: to > from ? 'up' : to < from ? 'down' : 'none',
    text: worse ? `${problem.short} · ${worse.text}` : problem.short,
    full: `${PREVIEW_LEAD} ${problem.short}.${worse ? worse.full.slice(PREVIEW_LEAD.length) : ''}`,
  };
}

/**
 * The one thing to say about a swap, the first of: the bracket broken, a line falling below its range, the last card of
 * a coverage lost, a line rising above, one moving further off, one back in range, one closer. With none of those, the
 * score when it moves. Without stat targets only a lost coverage can be said. A correction says its problem first.
 */
export function impactLine({ before, after, changes, coverage, problem }: ImpactInput): ImpactLine {
  if (!before || !after) return lostLine(coverage) ?? NO_STATS_LINE;
  const data = { before, after, changes, coverage };
  if (problem) return correctionLine(problem, data);
  const picked =
    worseLine(data) ??
    bracketAt(data, 'further') ??
    statAt(changes, 'further') ??
    bracketAt(data, 'restored') ??
    statAt(changes, 'restored') ??
    bracketAt(data, 'closer') ??
    statAt(changes, 'closer');
  if (picked) return picked;

  const quiet = (text: string, full: string): ImpactLine => ({ meaning: 'neutral', direction: 'none', text, full });
  const now = `${after.okCount} of ${after.total}`;
  if (checksMoved(before, after)) {
    const was = `${before.okCount} of ${before.total}`;
    return quiet(`${was} checks → ${now}`, `${PREVIEW_LEAD} ${now} checks passed, from ${was}.`);
  }
  // Counts that move inside their ranges are a change, just not one that matters.
  if (!statsUnchanged(data)) return quiet(`Still ${now} checks passed`, `${PREVIEW_LEAD} still ${now} checks passed.`);
  return quiet('No change to your stats', `${PREVIEW_LEAD} no change to your deck stats.`);
}
