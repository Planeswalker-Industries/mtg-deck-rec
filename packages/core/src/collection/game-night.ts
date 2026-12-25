import type { ColorIdentity } from '../contract';

/**
 * Game Night: several complete decks from one collection, no copy of a card in two of them. A card owned twice may be in
 * two decks.
 *
 * Built one after another, the first deck takes the best of what they share and the last is left short. So the table is
 * dealt in two passes: every seat first builds from the whole collection, the copies that more seats want than the
 * player owns are split between them in turn, and then each seat builds again, one after another, from what is left,
 * never touching what is held for a seat still to come. The second pass is what guarantees that no copy is used twice.
 */

/** Seats at a table: a duel up to a full pod. */
export const TABLE_SEATS = [2, 3, 4] as const;
export type TableSeats = (typeof TABLE_SEATS)[number];

/**
 * What a place down Discover's order costs a commander, against 1 for sharing every colour with a seat already taken.
 * At 0.08 a table reaches about a dozen places down for a commander of other colours, the whole of Discover's list.
 */
const RANK_COST = 0.08;

/** A commander (or a pair) that could take a seat, best match first in its list. */
export interface SeatCandidate {
  /** The commander key's slug. */
  slug: string;
  commanders: readonly number[];
  identity: ColorIdentity;
}

/** The share of two identities' colours that both have, 0 to 1. Two colourless commanders share everything. */
function sharedColours(a: ColorIdentity, b: ColorIdentity): number {
  const all = new Set([...a, ...b]);
  if (all.size === 0) return 1;
  return [...a].filter((colour) => b.includes(colour)).length / all.size;
}

/**
 * The commanders for a table: the best match, then each next one that trades least of its rank for colours the seats
 * taken don't have, since decks of other colours want other cards. `taken` keeps its seats (and order). Fewer than
 * `seats` when the candidates run out.
 */
export function seatCommanders<T extends SeatCandidate>(candidates: readonly T[], seats: number, taken: readonly T[] = []): T[] {
  const table = [...taken];
  while (table.length < seats) {
    const seated = new Set(table.flatMap((seat) => seat.commanders));
    const open = candidates
      .map((candidate, rank) => ({
        candidate,
        cost: rank * RANK_COST + table.reduce((sum, seat) => sum + sharedColours(candidate.identity, seat.identity), 0),
      }))
      .filter(({ candidate }) => !candidate.commanders.some((id) => seated.has(id)));
    const [first, ...rest] = open;
    if (!first) break;
    table.push(rest.reduce((best, next) => (next.cost < best.cost ? next : best), first).candidate);
  }
  return table;
}

/** Copies by card id. */
export type Copies = ReadonlyMap<number, number>;

/** `copies` with one of each card in `used` taken out; a card with none left is gone. */
export function withoutCopies(copies: Copies, used: Iterable<number>): Map<number, number> {
  const left = new Map(copies);
  for (const id of used) {
    const n = (left.get(id) ?? 0) - 1;
    if (n > 0) left.set(id, n);
    else left.delete(id);
  }
  return left;
}

/** The copies free to deal: those owned, less those in the player's built decks. */
export function freeCopies(owned: Copies, held: Copies): Map<number, number> {
  return new Map([...owned].map(([id, n]) => [id, n - (held.get(id) ?? 0)] as const).filter(([, n]) => n > 0));
}

/** One pick of a seat's build: a physical card from the collection, and how much the deck wants it. */
export interface TablePick {
  cardId: number;
  score: number;
}

export interface DealtSeat<B> {
  build: B;
  picks: readonly TablePick[];
}

/** Which seats hold a contested card's copies, by card id: seats by their place at the table. */
export function splitContested(drafts: readonly (readonly TablePick[])[], copies: Copies): Map<number, number[]> {
  const wanted = new Map<number, { seat: number; score: number }[]>();
  drafts.forEach((picks, seat) => {
    for (const { cardId, score } of picks) wanted.set(cardId, [...(wanted.get(cardId) ?? []), { seat, score }]);
  });
  const won = drafts.map(() => 0);
  const holders = new Map<number, number[]>();
  for (const [cardId, seats] of wanted) {
    const owned = copies.get(cardId) ?? 0;
    // The seat that has won the fewest goes first, then the one that wants the card most, then the earlier seat.
    const order =
      seats.length > owned
        ? [...seats].sort((a, b) => (won[a.seat] ?? 0) - (won[b.seat] ?? 0) || b.score - a.score || a.seat - b.seat).slice(0, owned)
        : seats;
    if (seats.length > owned) for (const { seat } of order) won[seat] = (won[seat] ?? 0) + 1;
    holders.set(
      cardId,
      order.map(({ seat }) => seat),
    );
  }
  return holders;
}

/**
 * Deals the table. `build` builds a seat's deck from the copies given and may use no other card, at most one copy of
 * each. Every commander's own copy is set aside first. A failed build rejects, and nothing is dealt.
 */
export async function dealTable<T extends SeatCandidate, B>(
  seats: readonly T[],
  free: Copies,
  build: (seat: T, copies: Map<number, number>) => Promise<DealtSeat<B>>,
): Promise<DealtSeat<B>[]> {
  const pool = withoutCopies(
    free,
    seats.flatMap((seat) => seat.commanders),
  );
  const drafts = await Promise.all(seats.map((seat) => build(seat, new Map(pool))));
  const holders = splitContested(
    drafts.map((draft) => draft.picks),
    pool,
  );
  const table: DealtSeat<B>[] = [];
  let left = pool;
  for (const [at, seat] of seats.entries()) {
    const copies = new Map(left);
    for (const [cardId, held] of holders) {
      // A seat never takes a copy held for one after it, unless it holds one of its own.
      const later = held.filter((other) => other > at).length;
      if (later === 0 || held.includes(at)) continue;
      const n = (copies.get(cardId) ?? 0) - later;
      if (n > 0) copies.set(cardId, n);
      else copies.delete(cardId);
    }
    const dealt = await build(seat, copies);
    table.push(dealt);
    left = withoutCopies(
      left,
      dealt.picks.map((pick) => pick.cardId),
    );
  }
  return table;
}

/** A table with every deck complete, and what stopped it at that size when more seats were asked for. */
export interface FullTable<T, B> {
  seats: T[];
  dealt: DealtSeat<B>[];
  /** Cards one more deck would be short of (the last to leave the table); null when every seat asked for was filled. */
  shortBy: number | null;
}

/**
 * Deals the largest table of complete decks: a deck with open slots can't be played tonight, so while any deck has some
 * the one with the most leaves the table and the rest are dealt again with its cards. Down to one deck when no two fit,
 * and to none when not even one does.
 */
export async function dealFullTable<T extends SeatCandidate, B>(
  asked: readonly T[],
  free: Copies,
  build: (seat: T, copies: Map<number, number>) => Promise<DealtSeat<B>>,
  openSlots: (build: B) => number,
): Promise<FullTable<T, B>> {
  let seats = [...asked];
  let shortBy: number | null = null;
  while (seats.length > 0) {
    const dealt = await dealTable(seats, free, build);
    const open = dealt.map((seat) => openSlots(seat.build));
    const most = Math.max(...open);
    if (most === 0) return { seats, dealt, shortBy };
    // The last of those equally short: the earlier seats are the better matches.
    const leaves = open.lastIndexOf(most);
    seats = seats.filter((_, at) => at !== leaves);
    shortBy = most;
  }
  return { seats: [], dealt: [], shortBy };
}

/** Between the codes in a table's address. */
const CODE_SEPARATOR = '-';
/** As `decks_code_shape` holds them: letters and digits only, so the separator is never part of one. */
const DECK_CODE = /^[A-Za-z0-9]{8,32}$/;
const MAX_SEATS = Math.max(...TABLE_SEATS);

/** A table's part of its address: its decks' public codes, in seat order. */
export const tableSegment = (codes: readonly string[]): string => codes.join(CODE_SEPARATOR);

/** The deck codes in a table's address, each once; null for what could never be one. */
export function tableCodes(segment: string): string[] | null {
  const codes = [...new Set(segment.split(CODE_SEPARATOR))];
  return codes.length <= MAX_SEATS && codes.every((code) => DECK_CODE.test(code)) ? codes : null;
}

/** The basic lands a table needs, which no collection is asked for, by name, most first. */
export function basicsNeeded(
  decks: readonly { basics: readonly { card: { name: string }; quantity: number }[] }[],
): { name: string; quantity: number }[] {
  const totals = new Map<string, number>();
  for (const { basics } of decks) for (const { card, quantity } of basics) totals.set(card.name, (totals.get(card.name) ?? 0) + quantity);
  return [...totals]
    .map(([name, quantity]) => ({ name, quantity }))
    .sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name));
}
