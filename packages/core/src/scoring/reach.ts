import type { Bracket } from '../contract';
import { cardsOutsideBand } from './bands';

/**
 * Reaching the bracket asked: when a build lands under it, the smallest change that lands on it. A deck reaches a bracket
 * by what the rules read (a combo, enough Game Changers, enough extra turns) or by its power (how close its cards come to
 * tournament play), so each of those is tried on the finished spells, and the one that costs the deck least goes in.
 * Pure: the build gives the cards, what they may cost, and how a deck reads.
 */

/** Past about a quarter of a deck's spells, trading cards for power makes another deck, not this one stronger. */
const MAX_POWER_SWAPS = 15;
/** Combos tried, best first: the first few that fit are the ones worth comparing. */
const MAX_COMBOS_TRIED = 40;

export interface ReachCard {
  id: number;
  /** The add score against the rest of the deck. */
  score: number;
  /** The deck stats lines it counts on, as indices into `ReachInput.targets`. */
  lines: readonly number[];
  /** How close the card is to tournament play (the power catalog's rate). */
  rate: number;
  /** Lands don't count toward the deck's share. */
  land?: boolean;
  /** What placing it costs; 0 for a card the player owns. */
  usd: number;
}

export interface ReachInput {
  asked: Bracket;
  /** The build's spells that may go, with what they cost it. */
  removable: readonly ReachCard[];
  /** The spells and lands that stay whatever happens: the player's own. */
  fixed: readonly ReachCard[];
  /** Legal cards the build could still place. */
  candidates: ReadonlyMap<number, ReachCard>;
  /** Each line's target: its band is what the deck is kept in. */
  targets: readonly number[];
  /** Spell slots still empty. */
  open: number;
  /** Money left; undefined without a limit. */
  spend: number | undefined;
  /** Combos that read as the bracket asked and need no more than their pieces, best first. */
  combos: readonly { pieces: readonly number[] }[];
  /** Whether a card counts toward a limit whose next step is the bracket asked, and how many more the deck needs. */
  limits: { gameChangers: Limit | null; extraTurns: Limit | null };
  /** What the deck of these cards (the commanders left out) reads as. */
  read: (ids: readonly number[]) => Bracket;
  /** The share a deck needs to read as the bracket by its power, and the one it must stay under. */
  power: { target: number; ceiling: number } | null;
}

export interface Limit {
  is: (id: number) => boolean;
  needed: number;
}

export type ReachBy = 'combo' | 'gameChangers' | 'power' | 'extraTurns';

export interface Reach {
  by: ReachBy;
  add: number[];
  cut: number[];
}

interface Plan extends Reach {
  /** Cards further outside the deck stats bands than before. */
  off: number;
  /** Score given up. */
  loss: number;
}

const sum = (xs: Iterable<number>): number => {
  let total = 0;
  for (const x of xs) total += x;
  return total;
};

/** How many cards the lines sit outside their bands. */
const outside = (counts: readonly number[], targets: readonly number[]) =>
  sum(targets.map((target, line) => cardsOutsideBand(counts[line] ?? 0, target)));

const countLines = (cards: readonly ReachCard[], lines: number) => {
  const counts = new Array<number>(lines).fill(0);
  for (const card of cards) for (const line of card.lines) counts[line] = (counts[line] ?? 0) + 1;
  return counts;
};

/** How far outside the bands one card out and one in would move the lines. */
function moved(counts: readonly number[], targets: readonly number[], out: ReachCard | null, into: ReachCard | null): number {
  const delta = new Map<number, number>();
  for (const line of out?.lines ?? []) delta.set(line, (delta.get(line) ?? 0) - 1);
  for (const line of into?.lines ?? []) delta.set(line, (delta.get(line) ?? 0) + 1);
  let total = 0;
  for (const [line, by] of delta) {
    const target = targets[line];
    if (by === 0 || target === undefined) continue;
    const held = counts[line] ?? 0;
    total += cardsOutsideBand(held + by, target) - cardsOutsideBand(held, target);
  }
  return total;
}

const shift = (counts: number[], card: ReachCard, by: 1 | -1) => {
  for (const line of card.lines) counts[line] = (counts[line] ?? 0) + by;
};

/**
 * Puts these cards in, for the spells the deck misses least; null when they can't all go in or don't land on the bracket.
 * `stay`: cards of the deck the change relies on (the combo pieces it already holds), never cut for it.
 */
function placed(input: ReachInput, by: ReachBy, ids: readonly number[], stay: ReadonlySet<number>): Plan | null {
  const { removable, fixed, targets } = input;
  const adds = ids.flatMap((id) => input.candidates.get(id) ?? []);
  if (adds.length < ids.length) return null;
  const here = new Set(ids);
  let left = removable.filter((card) => !here.has(card.id));
  const counts = countLines([...fixed, ...removable, ...adds], targets.length);
  const before = outside(countLines([...fixed, ...removable], targets.length), targets);
  const cut: ReachCard[] = [];
  while (cut.length < adds.length - input.open) {
    let best: ReachCard | null = null;
    let bestOff = 0;
    for (const card of left) {
      if (stay.has(card.id)) continue;
      const off = moved(counts, targets, card, null);
      if (!best || off < bestOff || (off === bestOff && (card.score < best.score || (card.score === best.score && card.id < best.id)))) {
        best = card;
        bestOff = off;
      }
    }
    if (!best) return null;
    cut.push(best);
    shift(counts, best, -1);
    left = left.filter((card) => card !== best);
  }
  if (!paidFor(input, adds, cut)) return null;
  if (input.read([...fixed, ...left, ...adds].map((card) => card.id)) !== input.asked) return null;
  return {
    by,
    add: adds.map((card) => card.id),
    cut: cut.map((card) => card.id),
    off: outside(counts, targets) - before,
    loss: sum(cut.map((card) => card.score)) - sum(adds.map((card) => card.score)),
  };
}

/** A card bought for the build and taken out again gives its money back. */
const paidFor = (input: ReachInput, adds: readonly ReachCard[], cut: readonly ReachCard[]): boolean =>
  input.spend === undefined || sum(adds.map((card) => card.usd)) - sum(cut.map((card) => card.usd)) <= input.spend + CENT / 2;
const CENT = 0.01;
/** Sums of rates carry a little floating point noise. */
const ROUNDING = 1e-9;

/**
 * One card for another until the deck's share reads as the bracket: each time the trade that costs least for the power it
 * buys, among those that carry their share of what is still needed, so the trades allowed aren't spent on crumbs.
 */
function stronger(input: ReachInput): Plan | null {
  const { power, targets, fixed } = input;
  if (!power) return null;
  const deck = [...input.removable];
  const counts = countLines([...fixed, ...deck], targets.length);
  const before = outside(counts, targets);
  const pool = new Map(input.candidates);
  const add: ReachCard[] = [];
  const cut: ReachCard[] = [];
  // Empty slots are the build's to fill: a trade never leaves one, so they don't matter here.
  const size = [...fixed, ...deck].filter((card) => !card.land).length;
  let total = sum([...fixed, ...deck].map((card) => card.rate));
  while (add.length < MAX_POWER_SWAPS) {
    let best: { out: ReachCard; into: ReachCard; off: number; price: number } | null = null;
    const worthwhile = (power.target * size - total) / (MAX_POWER_SWAPS - add.length);
    for (const out of deck) {
      // A card just traded in stays.
      if (add.includes(out)) continue;
      for (const into of pool.values()) {
        const gain = into.rate - out.rate;
        if (gain <= 0 || gain < worthwhile - ROUNDING || (total + gain) / size >= power.ceiling) continue;
        const price = (out.score - into.score) / gain;
        const off = moved(counts, targets, out, into);
        if (best && (off > best.off || (off === best.off && price >= best.price))) continue;
        if (!paidFor(input, [...add, into], [...cut, out])) continue;
        best = { out, into, off, price };
      }
    }
    if (!best) return null;
    const { out, into } = best;
    pool.delete(into.id);
    const next = deck.map((card) => (card === out ? into : card));
    const reads = input.read([...fixed, ...next].map((card) => card.id));
    // Past a limit or into a combo the bracket doesn't allow: not this card.
    if (reads > input.asked) continue;
    deck.splice(0, deck.length, ...next);
    shift(counts, out, -1);
    shift(counts, into, 1);
    total += into.rate - out.rate;
    add.push(into);
    cut.push(out);
    if (reads === input.asked) {
      return {
        by: 'power',
        add: add.map((card) => card.id),
        cut: cut.map((card) => card.id),
        off: outside(counts, targets) - before,
        loss: sum(cut.map((card) => card.score)) - sum(add.map((card) => card.score)),
      };
    }
  }
  return null;
}

/**
 * The best-scoring cards of a limited kind, as many as the bracket asked needs. One that would take the deck past the
 * bracket (a category it allows none of, a combo it completes) or leave too little for the rest is passed over.
 */
function enough(input: ReachInput, by: ReachBy, limit: Limit | null): Plan | null {
  if (!limit || limit.needed <= 0) return null;
  const { removable, fixed, spend } = input;
  const kind = [...input.candidates.values()].filter((card) => limit.is(card.id)).sort((a, b) => b.score - a.score || a.id - b.id);
  const deck = [...fixed, ...removable].map((card) => card.id);
  // The most the cards going out could give back.
  const refund = sum(
    removable
      .map((card) => card.usd)
      .sort((a, b) => b - a)
      .slice(0, limit.needed),
  );
  const chosen: ReachCard[] = [];
  for (const card of kind) {
    if (chosen.length >= limit.needed) break;
    const next = [...chosen, card];
    if (input.read([...deck, ...next.map((c) => c.id)]) > input.asked) continue;
    if (spend !== undefined) {
      const cheapest = kind
        .filter((c) => !next.includes(c))
        .map((c) => c.usd)
        .sort((a, b) => a - b)
        .slice(0, limit.needed - next.length);
      if (sum(next.map((c) => c.usd)) + sum(cheapest) > spend + refund + CENT / 2) continue;
    }
    chosen.push(card);
  }
  if (chosen.length < limit.needed) return null;
  const stay = new Set(removable.filter((card) => limit.is(card.id)).map((card) => card.id));
  return placed(
    input,
    by,
    chosen.map((card) => card.id),
    stay,
  );
}

const milder = (a: Plan | null, b: Plan | null): Plan | null => {
  if (!a || !b) return a ?? b;
  return b.off < a.off || (b.off === a.off && b.loss < a.loss) ? b : a;
};

/**
 * The change that lands the build on the bracket asked, or null when nothing it may place does. What the bracket rules name
 * comes first: a combo or Game Changers, whichever leaves deck stats closest to where they were, then gives up least score;
 * then extra turns. Among combos the first that fits wins, since they come best first. Stronger cards are the last resort:
 * they move the power reading, which says less about a deck than what the rules name.
 */
export function reachBracket(input: ReachInput): Reach | null {
  let combo: Plan | null = null;
  const held = new Set([...input.fixed, ...input.removable].map((card) => card.id));
  const missing = (pieces: readonly number[]) => pieces.filter((id) => !held.has(id));
  // What a combo costs is known before it is tried: one beyond every refund never takes a place among those that are.
  const refunds = input.removable.map((card) => card.usd).sort((a, b) => b - a);
  const payable = input.combos.filter(({ pieces }) => {
    const ids = missing(pieces);
    const usd = sum(ids.map((id) => input.candidates.get(id)?.usd ?? 0));
    return input.spend === undefined || usd <= input.spend + sum(refunds.slice(0, ids.length)) + CENT / 2;
  });
  for (const { pieces } of payable.slice(0, MAX_COMBOS_TRIED)) {
    combo = placed(input, 'combo', missing(pieces), new Set(pieces));
    if (combo) break;
  }
  const best =
    milder(combo, enough(input, 'gameChangers', input.limits.gameChangers)) ??
    enough(input, 'extraTurns', input.limits.extraTurns) ??
    stronger(input);
  return best ? { by: best.by, add: best.add, cut: best.cut } : null;
}
