import { isFrontLand } from '../scoring/add';
import { lineChange, type StatChange } from './change';
import { statDeltas, withinTolerance, withSwap, type DeckStatsReport, type StatLine, type TallyCard } from './deck-tally';
import { manaBase, type ManaDeck } from './mana-base';

/**
 * What the chips beside a card say: how a card coming in compares with the card going out ("Mana value 9 → 8",
 * "Instant speed", "2/2 → 4/4", "Played more"), and which Deck stats lines the move changes. Pure: the caller supplies
 * what it knows about each card, and a fact either card lacks makes no mark rather than a guess.
 */

/** A colour row's key is this and the colour's letter. */
const SOURCES_PREFIX = 'sources:';

/** The deck's sources per colour with one copy of `add` in and one of `remove` out, unrounded. */
function sourcesWith(deck: ManaDeck, add: TallyCard | null, remove: TallyCard | null): Map<string, number> {
  const { colours } = manaBase(withSwap(deck.main, add, remove), deck.commanders, deck.deckColours);
  return new Map(colours.map((need) => [need.colour, need.sources]));
}

/**
 * The Deck stats lines one card in and one card out would move, in Deck stats' order, each judged as Review judges a
 * change (`lineChange`). Cheap enough to run for every card: a `statDeltas` read and no regrade. A colour row is in
 * line on its exact sources, which its delta (tenths, from a count rounded down) can't say, so the mana base is read
 * once more, only for a card that moves a colour row.
 */
export function lineMoves(report: DeckStatsReport, add: TallyCard | null, remove: TallyCard | null): StatChange[] {
  if (!add && !remove) return [];
  const deltas = statDeltas(report.stats, add, remove, report.mana.deck);
  let sources: Map<string, number> | null = null;
  const inLine = (line: StatLine): boolean => {
    if (line.group !== 'colours') return withinTolerance(line.value, line.target);
    sources ??= sourcesWith(report.mana.deck, add, remove);
    return (sources.get(line.key.slice(SOURCES_PREFIX.length)) ?? 0) >= line.target;
  };
  return report.stats.flatMap((stat) => {
    const moved = deltas.get(stat.key);
    if (!moved) return [];
    const after: StatLine = { ...stat, value: stat.value + moved.delta, target: moved.target ?? stat.target };
    after.ok = inLine(after);
    if (after.state !== 'ignored') after.state = after.ok ? 'ok' : 'off';
    return lineChange(stat, after) ?? [];
  });
}

/** What comparing reads from each card. */
export interface CompareCard {
  manaValue: number;
  /** The front face's type line decides speed: an instant or a card with flash beats one cast at sorcery speed. */
  typeLine: string;
  keywords: readonly string[];
  /** Share of the decks its play data counts that run the card (0..1), null without play data. */
  inclusionRate: number | null;
  /** Printed power and toughness, null for a non-creature or when unknown; "*" and the like make no mark. */
  power: string | null;
  toughness: string | null;
}

/** neutral: a difference with no good or bad side (mana value, popularity, a body that trades one number for another). */
export type CompareTone = 'better' | 'worse' | 'neutral';

export interface CompareMark {
  /** Stable key per kind of mark, for lists. */
  key: 'cost' | 'play' | 'speed' | 'body';
  tone: CompareTone;
  /** Which way the thing moves: more (a higher mana value, a bigger body) is up. */
  direction: 'up' | 'down';
  /** What the chip shows: "Mana value 9 → 8", "Instant speed", "2/2 → 4/4", "Played more". */
  label: string;
  /** The same in words for screen readers, with the judgement its colour carries: "bigger body, 2/2 to 4/4". */
  detail: string;
}

/** Play-rate gaps under this share (five points) are noise and make no mark. */
export const PLAY_MARK_MIN_SHARE = 0.05;

type Speed = 0 | 1 | 2;

/** 2 for instant speed (an instant, or flash), 1 for sorcery speed, 0 for a land, which isn't cast. */
function speedOf(card: CompareCard): Speed {
  if (isFrontLand(card.typeLine)) return 0;
  const front = card.typeLine.split(' // ')[0] ?? card.typeLine;
  if (/\bInstant\b/.test(front) || card.keywords.includes('Flash')) return 2;
  return 1;
}

const whole = (s: string | null): number | null => (s !== null && /^\d+$/.test(s) ? Number(s) : null);

/**
 * The marks for putting `incoming` in place of `outgoing`, in a fixed order: mana value, speed, body, play. Price makes
 * no mark. Mana value is never judged: a lower one doesn't mean a card costs less to cast. Play rates say only which is
 * played more, since the caller doesn't pass whose decks they count.
 */
export function compareCards(outgoing: CompareCard, incoming: CompareCard): CompareMark[] {
  const marks: CompareMark[] = [];

  const outLand = speedOf(outgoing) === 0;
  const inLand = speedOf(incoming) === 0;
  if (!outLand && !inLand) {
    const [from, to] = [outgoing.manaValue, incoming.manaValue];
    if (from !== to) {
      marks.push({
        key: 'cost',
        tone: 'neutral',
        direction: to > from ? 'up' : 'down',
        label: `Mana value ${from} → ${to}`,
        detail: `mana value ${from} to ${to}`,
      });
    }
    const speed = speedOf(incoming) - speedOf(outgoing);
    if (speed > 0) marks.push({ key: 'speed', tone: 'better', direction: 'up', label: 'Instant speed', detail: 'gains instant speed' });
    else if (speed < 0) {
      marks.push({ key: 'speed', tone: 'worse', direction: 'down', label: 'Sorcery speed', detail: 'loses instant speed' });
    }
  }

  const [op, ot, ip, it] = [whole(outgoing.power), whole(outgoing.toughness), whole(incoming.power), whole(incoming.toughness)];
  if (op !== null && ot !== null && ip !== null && it !== null && (ip !== op || it !== ot)) {
    const label = `${op}/${ot} → ${ip}/${it}`;
    const bodies = `${op}/${ot} to ${ip}/${it}`;
    if (ip >= op && it >= ot) marks.push({ key: 'body', tone: 'better', direction: 'up', label, detail: `bigger body, ${bodies}` });
    else if (ip <= op && it <= ot) marks.push({ key: 'body', tone: 'worse', direction: 'down', label, detail: `smaller body, ${bodies}` });
    else marks.push({ key: 'body', tone: 'neutral', direction: ip > op ? 'up' : 'down', label, detail: `body ${bodies}` });
  }

  if (outgoing.inclusionRate !== null && incoming.inclusionRate !== null) {
    const gap = incoming.inclusionRate - outgoing.inclusionRate;
    if (Math.abs(gap) >= PLAY_MARK_MIN_SHARE) {
      marks.push(
        gap > 0
          ? { key: 'play', tone: 'neutral', direction: 'up', label: 'Played more', detail: 'played more often' }
          : { key: 'play', tone: 'neutral', direction: 'down', label: 'Played less', detail: 'played less often' },
      );
    }
  }

  return marks;
}
