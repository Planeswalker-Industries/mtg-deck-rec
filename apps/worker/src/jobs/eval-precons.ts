import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { COLOR_ORDER, COMMANDER_DECK_SIZE } from '@mtg/core/commander';
import { manaSymbols, parseEvalConfig, sample, seededRandom, splitBasics, type BasicColour } from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { connect, reserve } from '../lib/db';
import { readSnapshot } from '../lib/eval-snapshot';
import { seedFor, type Data, type EvalDeck } from './eval-holdout';

/**
 * The test pairs of the deck-health checks (T132): for each precon commander its stock list, players' upgraded versions
 * of it, and deliberately damaged copies of both. Stock and upgraded share the commander, so its strength cancels; a
 * damaged copy is worse than its deck by construction.
 *
 * `cli eval:precons` reads which Commander sets each card is printed in, once, into
 * `MTG_DATA_DIR/eval-cache/precon-sets-<date>.json` (run it against the database the eval snapshot came from, so the
 * card ids match). `cli eval:precons --from <snapshot> --precon-sets <file>` draws the pairs and prints counts only.
 * Nothing here reads a play rate, and no stock list is imported: a list several players hold unchanged whose cards
 * nearly all come from one Commander set is a stock precon.
 */

/** Stock lists and upgraded decks are read from this source alone: the one whose unchanged copies are separate players. */
const PRECON_SOURCE = 'archidekt';
/** A list this many players hold unchanged is one they bought, not one of them built. */
export const STOCK_MIN_HOLDERS = 3;
/** A stock list's nonbasic cards come from one Commander set at least this often (reprints sit in several sets). */
export const STOCK_MIN_SET_SHARE = 0.9;
/** An upgraded deck keeps at least this share of the stock list's nonbasic cards: below it, it is another deck. */
export const UPGRADED_MIN_KEPT_SHARE = 0.5;
/** …and less than this share: above it, it is the stock list with a card or two swapped. */
export const UPGRADED_MAX_KEPT_SHARE = 0.95;
/** An upgraded deck counts as many cards as the stock list, give or take this many: others are partway built. */
export const UPGRADED_SIZE_SLACK = 1;
/** Commanders with fewer upgraded decks are left out: too few pairs to speak for the commander. */
export const MIN_UPGRADED_DECKS = 10;
/** The few-lands damage takes this many lands out for spells: about a fifth of a mana base, a deck that stumbles. */
export const FEW_LANDS_REMOVED = 8;
/** The wrong-colours damage needs this many basics to change colour: fewer barely moves a mana base. */
export const WRONG_COLOURS_MIN_MOVED = 4;
/** Random draws tried before the pool is filtered to what is left: a deck holds few of a pool's cards, so one is enough almost always. */
const DRAW_TRIES = 20;

// The split's hash, as the 2026-12-17 probe wrote it: the halves must come out the same as the probe's, so its
// constants are fixed and no other hash will do.
const SPLIT_HASH_MULTIPLIER = 31;
const SPLIT_HASH_MIX = 0x2c1b3c6d;
const SPLIT_HASH_FIRST_SHIFT = 15;
const SPLIT_HASH_LAST_SHIFT = 13;

const COLOURS = [...COLOR_ORDER] as ('W' | 'U' | 'B' | 'R' | 'G')[];

/** What the precon work reads of the eval data: the cards, which of them are spells, and the mana a card makes or finds. */
export type PreconData = Pick<Data, 'cards' | 'nonland' | 'mana'>;

export type PreconHalf = 'development' | 'final';

/**
 * The half a precon commander falls in, by a hash of its commander ids. Checks and weights are chosen on the
 * development half; the final half is read once (T132 Task 5).
 */
export function preconHalf(commanderIds: readonly number[]): PreconHalf {
  const key = `{${[...commanderIds].sort((a, b) => a - b).join(',')}}`;
  let h = 0;
  for (const c of key) h = (Math.imul(h, SPLIT_HASH_MULTIPLIER) + c.charCodeAt(0)) | 0;
  h ^= h >>> SPLIT_HASH_FIRST_SHIFT;
  h = Math.imul(h, SPLIT_HASH_MIX);
  return ((h ^ (h >>> SPLIT_HASH_LAST_SHIFT)) & 1) === 1 ? 'final' : 'development';
}

export interface Precon {
  /** The commander ids ascending, joined by ':' (`EvalDeck.key`). */
  key: string;
  commanderIds: number[];
  half: PreconHalf;
  /** The Commander set the stock list's cards come from. */
  set: string;
  /** Players who hold the stock list unchanged. */
  holders: number;
  stock: EvalDeck;
  upgraded: EvalDeck[];
  /** The nonland cards of the stock list an upgraded deck leaves out, at the median: the size of a real change. */
  changed: number;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
};

const sizeOf = (deck: Pick<EvalDeck, 'cardIds' | 'basicLands'>) => deck.cardIds.length + deck.basicLands;

/** The Commander set most of a list's nonbasic cards are printed in, with that share; ties go to the set code first in order. */
function mainSetOf(cardIds: readonly number[], sets: ReadonlyMap<number, readonly string[]>): { set: string; share: number } | null {
  const counts = new Map<string, number>();
  for (const id of cardIds) for (const set of sets.get(id) ?? []) counts.set(set, (counts.get(set) ?? 0) + 1);
  const [top] = [...counts].sort(([a, n], [b, m]) => m - n || a.localeCompare(b));
  return top && cardIds.length > 0 ? { set: top[0], share: top[1] / cardIds.length } : null;
}

/**
 * The precon commanders in `decks`: the stock list (held unchanged by `STOCK_MIN_HOLDERS` players or more, nearly all of
 * it from one Commander set; the most-held one per commander) and the upgraded decks (most of the stock list kept, the
 * same card count), for commanders with `MIN_UPGRADED_DECKS` or more of them. In commander key order.
 */
export function findPrecons(
  decks: readonly EvalDeck[],
  sets: ReadonlyMap<number, readonly string[]>,
  data: Pick<Data, 'nonland'>,
): Precon[] {
  const byKey = new Map<string, EvalDeck[]>();
  for (const deck of decks) {
    if (deck.source !== PRECON_SOURCE) continue;
    const list = byKey.get(deck.key);
    if (list) list.push(deck);
    else byKey.set(deck.key, [deck]);
  }
  const precons: Precon[] = [];
  for (const [key, own] of byKey) {
    const copies = new Map<string, { first: EvalDeck; holders: number }>();
    for (const deck of own) {
      const seen = copies.get(deck.contentHash);
      if (seen) seen.holders++;
      else copies.set(deck.contentHash, { first: deck, holders: 1 });
    }
    let best: { stock: EvalDeck; holders: number; set: string; share: number } | null = null;
    for (const { first, holders } of copies.values()) {
      if (holders < STOCK_MIN_HOLDERS) continue;
      const main = mainSetOf(first.cardIds, sets);
      if (!main || main.share < STOCK_MIN_SET_SHARE) continue;
      const better =
        best === null ||
        holders > best.holders ||
        (holders === best.holders &&
          (main.share > best.share || (main.share === best.share && first.contentHash < best.stock.contentHash)));
      if (better) best = { stock: first, holders, ...main };
    }
    if (!best) continue;
    const { stock } = best;
    const stockCards = new Set(stock.cardIds);
    const upgraded = own.filter((deck) => {
      const kept = deck.cardIds.filter((id) => stockCards.has(id)).length / stockCards.size;
      return (
        kept >= UPGRADED_MIN_KEPT_SHARE && kept < UPGRADED_MAX_KEPT_SHARE && Math.abs(sizeOf(deck) - sizeOf(stock)) <= UPGRADED_SIZE_SLACK
      );
    });
    if (upgraded.length < MIN_UPGRADED_DECKS) continue;
    const stockSpells = stock.cardIds.filter((id) => data.nonland.has(id));
    const changed = median(
      upgraded.map((deck) => {
        const held = new Set(deck.cardIds);
        return stockSpells.filter((id) => !held.has(id)).length;
      }),
    );
    precons.push({
      key,
      commanderIds: stock.commanderIds,
      half: preconHalf(stock.commanderIds),
      set: best.set,
      holders: best.holders,
      stock,
      upgraded,
      changed,
    });
  }
  return precons.sort((a, b) => a.key.localeCompare(b.key));
}

/** A deck as the checks read it: the cards, and the basics by colour (the corpus holds only how many). */
export interface TestDeck {
  /** `source:sourceDeckId` of the player's deck; a damaged copy keeps its deck's id. */
  id: string;
  commanderIds: number[];
  /** Colour identity bitmask of the commanders. */
  identity: number;
  /** Non-basic cards in the 99. */
  cardIds: number[];
  /** Basic lands per colour ('C' is Wastes). */
  basics: Map<BasicColour, number>;
}

/** Coloured mana symbols the deck's commanders and spells ask for, per colour (`manaSymbols`). */
function colourDemand(deck: Pick<TestDeck, 'commanderIds' | 'cardIds'>, data: PreconData): Map<string, number> {
  const demand = new Map<string, number>();
  const commanders = new Set(deck.commanderIds);
  for (const id of [...deck.commanderIds, ...deck.cardIds]) {
    if (!data.nonland.has(id) && !commanders.has(id)) continue;
    for (const [colour, n] of manaSymbols(data.cards.get(id)?.summary.manaCost ?? '')) demand.set(colour, (demand.get(colour) ?? 0) + n);
  }
  return demand;
}

/** A player's deck with its basics split by its spells' mana symbols, as a build splits them and `gradePlayerDeck` reads them. */
export function testDeckOf(deck: EvalDeck, data: PreconData): TestDeck {
  return {
    id: deck.id,
    commanderIds: [...deck.commanderIds],
    identity: deck.identity,
    cardIds: [...deck.cardIds],
    basics: splitBasics(deck.basicLands, deck.identity, colourDemand(deck, data)),
  };
}

const basicCount = (deck: Pick<TestDeck, 'basics'>) => [...deck.basics.values()].reduce((a, b) => a + b, 0);
const identityColours = (mask: number) => COLOURS.filter((_, i) => (mask & (1 << i)) !== 0);

/**
 * Why a deck isn't a legal Commander deck, as the words after "the deck", or null when it is: 100 cards with the
 * commanders, no card twice, every card Commander-legal and inside the commanders' colours, basics of those colours only.
 */
export function illegalReason(deck: TestDeck, data: PreconData): string | null {
  const size = deck.commanderIds.length + deck.cardIds.length + basicCount(deck);
  if (size !== COMMANDER_DECK_SIZE) return `is not a ${COMMANDER_DECK_SIZE}-card deck`;
  const seen = new Set(deck.commanderIds);
  for (const id of deck.cardIds) {
    if (seen.has(id)) return 'holds a card twice';
    seen.add(id);
    const card = data.cards.get(id);
    if (!card?.legal || card.isBasicLand) return 'holds a card that is not Commander-legal';
    if ((card.colorIdentity & ~deck.identity) !== 0) return 'holds a card outside the colours';
  }
  const colours: readonly string[] = identityColours(deck.identity);
  for (const [colour, n] of deck.basics)
    if (n > 0 && colour !== 'C' && !colours.includes(colour)) return 'holds a basic outside the colours';
  return null;
}

const frontOf = (typeLine: string) => typeLine.split(' // ')[0] ?? typeLine;
const backIsLand = (typeLine: string) =>
  typeLine
    .split(' // ')
    .slice(1)
    .some((face) => /\bLand\b/.test(face));

/**
 * Ramp, as the mana a card adds beyond the land drop: a spell that puts a land down, or a permanent that makes mana.
 * Rituals make mana once and a spell with a land on its back is a land drop, so neither counts. Read from what the card
 * does (the catalog's mana fields), never from a role count or a play rate.
 */
export function isRamp(id: number, data: PreconData): boolean {
  if (!data.nonland.has(id)) return false;
  const typeLine = data.cards.get(id)?.summary.typeLine ?? '';
  const mana = data.mana.get(id);
  if (!mana || backIsLand(typeLine)) return false;
  if (mana.findsMana) return true;
  return Boolean(mana.producedMana) && !/\b(Instant|Sorcery)\b/.test(frontOf(typeLine));
}

/** The cards a damaged copy can take in, for one colour identity: every Commander-legal spell inside the colours. */
export interface DamagePool {
  /** Ascending by card id. */
  spells: number[];
  byManaValue: Map<number, number[]>;
  /** The spells that are not ramp, by mana value. */
  plainByManaValue: Map<number, number[]>;
}

export function damagePool(identity: number, data: PreconData): DamagePool {
  const spells = [...data.cards]
    .filter(([id, card]) => card.legal && !card.isBasicLand && data.nonland.has(id) && (card.colorIdentity & ~identity) === 0)
    .map(([id]) => id)
    .sort((a, b) => a - b);
  const byManaValue = new Map<number, number[]>();
  const plainByManaValue = new Map<number, number[]>();
  const push = (into: Map<number, number[]>, manaValue: number, id: number) => {
    const list = into.get(manaValue);
    if (list) list.push(id);
    else into.set(manaValue, [id]);
  };
  for (const id of spells) {
    const manaValue = data.cards.get(id)?.summary.manaValue ?? 0;
    push(byManaValue, manaValue, id);
    if (!isRamp(id, data)) push(plainByManaValue, manaValue, id);
  }
  return { spells, byManaValue, plainByManaValue };
}

export const DAMAGE_KINDS = ['random', 'offTheme', 'noRamp', 'fewLands', 'wrongColours'] as const;
export type DamageKind = (typeof DAMAGE_KINDS)[number];

export const DAMAGE_LABELS: Readonly<Record<DamageKind, string>> = {
  random: 'random',
  offTheme: 'off-theme',
  noRamp: 'no ramp',
  fewLands: 'few lands',
  wrongColours: 'wrong colours',
};

/** A damaged copy with the number of cards changed, or why this kind of damage can't be done to the deck. */
export type Damaged = { ok: true; deck: TestDeck; changed: number } | { ok: false; reason: string };

const cannot = (reason: string): Damaged => ({ ok: false, reason });

/** A random member of `list` outside `taken`, or undefined when none is left. */
function drawOutside(list: readonly number[], taken: ReadonlySet<number>, random: () => number): number | undefined {
  for (let i = 0; i < DRAW_TRIES; i++) {
    const id = list[Math.floor(random() * list.length)];
    if (id !== undefined && !taken.has(id)) return id;
  }
  const left = list.filter((id) => !taken.has(id));
  return left[Math.floor(random() * left.length)];
}

const manaValueOf = (id: number, data: PreconData) => data.cards.get(id)?.summary.manaValue ?? 0;

/**
 * Swaps up to `limit` of `candidates` (cards of the deck, in the order given) for cards drawn from `poolFor(card)`,
 * none of them a card the deck held. A card with nothing to take its place stays and the next one is tried; `changed`
 * says how many left.
 */
function swapCards(
  deck: TestDeck,
  candidates: readonly number[],
  limit: number,
  poolFor: (id: number) => readonly number[],
  random: () => number,
): { deck: TestDeck; changed: number } {
  const taken = new Set([...deck.commanderIds, ...deck.cardIds]);
  const gone = new Set<number>();
  const added: number[] = [];
  for (const id of candidates) {
    if (gone.size >= limit) break;
    const add = drawOutside(poolFor(id), taken, random);
    if (add === undefined) continue;
    taken.add(add);
    gone.add(id);
    added.push(add);
  }
  return { deck: { ...deck, cardIds: [...deck.cardIds.filter((id) => !gone.has(id)), ...added] }, changed: gone.size };
}

/**
 * One kind of damage done to a legal deck, drawn from `random` (the same deck and seed give the same copy). The copy is
 * always a legal 100-card deck in the commanders' colours.
 * - `random`: `changed` spells (the size of a real upgrade for this commander) for random legal spells.
 * - `offTheme`: the same number, each for a random spell of equal mana value, so the curve stays and the plan goes.
 * - `noRamp`: every ramp card for another spell of equal mana value.
 * - `fewLands`: `FEW_LANDS_REMOVED` lands for random spells.
 * - `wrongColours`: every basic moved to the colour the deck's spells ask for least.
 */
export function damage(
  kind: DamageKind,
  deck: TestDeck,
  changed: number,
  pool: DamagePool,
  data: PreconData,
  random: () => number,
): Damaged {
  const illegal = illegalReason(deck, data);
  if (illegal) return cannot(`the deck ${illegal}`);
  const spells = deck.cardIds.filter((id) => data.nonland.has(id));
  switch (kind) {
    case 'random':
    case 'offTheme': {
      const count = Math.min(changed, spells.length);
      if (count <= 0) return cannot('no spell to change');
      // Every spell in a drawn order: one with no card of its mana value to take its place is passed over.
      const order = sample(spells, spells.length, random);
      const poolFor = kind === 'offTheme' ? (id: number) => pool.byManaValue.get(manaValueOf(id, data)) ?? [] : () => pool.spells;
      const swapped = swapCards(deck, order, count, poolFor, random);
      return swapped.changed < count ? cannot('too few spells to take their place') : { ok: true, ...swapped };
    }
    case 'noRamp': {
      const ramp = spells.filter((id) => isRamp(id, data));
      if (ramp.length === 0) return cannot('no ramp to take out');
      const swapped = swapCards(deck, ramp, ramp.length, (id) => pool.plainByManaValue.get(manaValueOf(id, data)) ?? [], random);
      return swapped.changed < ramp.length ? cannot('no other spell of equal mana value for a ramp card') : { ok: true, ...swapped };
    }
    case 'fewLands': {
      const lands = deck.cardIds.filter((id) => !data.nonland.has(id));
      const slots: (number | BasicColour)[] = [...lands, ...[...deck.basics].flatMap(([colour, n]) => Array<BasicColour>(n).fill(colour))];
      if (slots.length < FEW_LANDS_REMOVED) return cannot(`fewer than ${FEW_LANDS_REMOVED} lands`);
      const removed = sample(slots, FEW_LANDS_REMOVED, random);
      const gone = new Set(removed.filter((slot): slot is number => typeof slot === 'number'));
      const basics = new Map(deck.basics);
      for (const slot of removed) if (typeof slot !== 'number') basics.set(slot, (basics.get(slot) ?? 0) - 1);
      const taken = new Set([...deck.commanderIds, ...deck.cardIds]);
      const added: number[] = [];
      for (let i = 0; i < FEW_LANDS_REMOVED; i++) {
        const add = drawOutside(pool.spells, taken, random);
        if (add === undefined) return cannot('too few spells to replace the lands');
        taken.add(add);
        added.push(add);
      }
      return {
        ok: true,
        deck: {
          ...deck,
          cardIds: [...deck.cardIds.filter((id) => !gone.has(id)), ...added],
          basics: new Map([...basics].filter(([, n]) => n > 0)),
        },
        changed: FEW_LANDS_REMOVED,
      };
    }
    case 'wrongColours': {
      const colours = identityColours(deck.identity);
      if (colours.length <= 1) return cannot('fewer than two colours');
      const demand = colourDemand(deck, data);
      const least = Math.min(...colours.map((c) => demand.get(c) ?? 0));
      const candidates = colours.filter((c) => (demand.get(c) ?? 0) === least);
      const to = candidates[Math.floor(random() * candidates.length)];
      if (to === undefined) return cannot('fewer than two colours');
      const moved = colours.reduce((n, c) => n + (c === to ? 0 : (deck.basics.get(c) ?? 0)), 0);
      if (moved < WRONG_COLOURS_MIN_MOVED) return cannot(`fewer than ${WRONG_COLOURS_MIN_MOVED} basics of another colour`);
      const wastes = deck.basics.get('C') ?? 0;
      const basics = new Map<BasicColour, number>([[to, moved + (deck.basics.get(to) ?? 0)]]);
      if (wastes > 0) basics.set('C', wastes);
      return { ok: true, deck: { ...deck, basics }, changed: moved };
    }
  }
}

/** The seed's salt for one kind of damage, so each kind draws its own cards for the same deck. */
const damageSalt = (kind: DamageKind) => `damage:${kind}`;

/**
 * Every kind of damage for one of a precon's decks (its stock list or an upgraded one), each drawn from the run's seed
 * and the deck's id.
 */
export function damagedCopies(
  deck: EvalDeck,
  precon: Pick<Precon, 'changed'>,
  pool: DamagePool,
  data: PreconData,
  seed: number,
): Map<DamageKind, Damaged> {
  const intact = testDeckOf(deck, data);
  return new Map(
    DAMAGE_KINDS.map((kind) => [
      kind,
      damage(kind, intact, precon.changed, pool, data, seededRandom(seedFor(seed, damageSalt(kind), deck.id))),
    ]),
  );
}

/** Damage pools by colour identity, built once each: a pool is a pass over the whole catalog. */
export function damagePools(data: PreconData): (identity: number) => DamagePool {
  const pools = new Map<number, DamagePool>();
  return (identity) => {
    let pool = pools.get(identity);
    if (!pool) pools.set(identity, (pool = damagePool(identity, data)));
    return pool;
  };
}

export interface PreconSetsFile {
  takenAt: string;
  /** Card id → the codes of the Commander sets it is printed in. */
  sets: Record<string, string[]>;
}

export function loadPreconSets(file: string): Map<number, string[]> {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as PreconSetsFile;
  if (typeof parsed.sets !== 'object' || parsed.sets === null) throw new Error(`${file} is not a precon sets file from cli eval:precons.`);
  return new Map(Object.entries(parsed.sets).map(([id, codes]) => [Number(id), codes]));
}

/** Reads which Commander sets each card is printed in into the local file. Returns its path. */
export async function readPreconSets(): Promise<string> {
  const sql = connect();
  const db = await reserve(sql);
  try {
    const rows = await db<{ card_id: number; set_codes: string[] }[]>`
      select p.card_id, array_agg(distinct upper(p.set_code) order by upper(p.set_code)) as set_codes
      from public.printings p
      join public.sets s on s.code = p.set_code
      where s.set_type = 'commander'
      group by p.card_id
      order by p.card_id`;
    const takenAt = new Date().toISOString();
    const dir = path.join(DATA_DIR, 'eval-cache');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `precon-sets-${takenAt.slice(0, 10)}.json`);
    const sets = Object.fromEntries(rows.map((r) => [String(r.card_id), r.set_codes]));
    writeFileSync(file, JSON.stringify({ takenAt, sets } satisfies PreconSetsFile));
    const codes = new Set(rows.flatMap((r) => r.set_codes));
    console.log(`eval:precons: ${rows.length.toLocaleString('en-US')} cards in ${codes.size} Commander sets, written to ${file}.`);
    return file;
  } finally {
    db.release();
    await sql.end();
  }
}

/** The saved halves a run is checked against (`--split`): each commander's key, as `EvalDeck.key` writes it. */
interface SplitFile {
  development: { key: string }[];
  final: { key: string }[];
}

/**
 * Where the precons' halves differ from a saved split: a commander in the other half is an error, one missing from
 * either side is listed (a newer snapshot can add or lose a commander at the `MIN_UPGRADED_DECKS` line).
 */
export function splitDifferences(
  precons: readonly Pick<Precon, 'key' | 'half'>[],
  saved: SplitFile,
): { otherHalf: string[]; onlyHere: string[]; onlySaved: string[] } {
  const savedHalf = new Map<string, PreconHalf>([
    ...saved.development.map((c) => [c.key, 'development'] as const),
    ...saved.final.map((c) => [c.key, 'final'] as const),
  ]);
  const here = new Set(precons.map((p) => p.key));
  return {
    otherHalf: precons.filter((p) => savedHalf.has(p.key) && savedHalf.get(p.key) !== p.half).map((p) => p.key),
    onlyHere: precons.filter((p) => !savedHalf.has(p.key)).map((p) => p.key),
    onlySaved: [...savedHalf.keys()].filter((key) => !here.has(key)),
  };
}

const HALVES: readonly PreconHalf[] = ['development', 'final'];

/**
 * Draws the test pairs from a snapshot and prints how many there are per half: commanders, upgraded decks and damaged
 * copies of each kind, with the reasons a kind couldn't be done. Counts only: no decklist, no measure of any deck.
 */
export function countPrecons({ snapshotIn, setsFile, splitFile }: { snapshotIn: string; setsFile: string; splitFile?: string }): void {
  const snapshot = readSnapshot(snapshotIn);
  const { data } = snapshot;
  const sets = loadPreconSets(setsFile);
  const seed = parseEvalConfig(snapshot.scoring.eval).seed;
  const precons = findPrecons(data.decks, sets, data);
  const poolFor = damagePools(data);
  const count = (n: number) => n.toLocaleString('en-US');
  console.log(`eval:precons: snapshot of ${snapshot.takenAt.slice(0, 10)}, seed ${seed}; ${count(precons.length)} precon commanders.`);
  for (const half of HALVES) {
    const own = precons.filter((p) => p.half === half);
    const made = new Map<DamageKind, number>(DAMAGE_KINDS.map((kind) => [kind, 0]));
    const refused = new Map<string, number>();
    let decks = 0;
    for (const precon of own) {
      for (const deck of [precon.stock, ...precon.upgraded]) {
        decks++;
        // A deck that isn't a legal 100 cards gets no copy of any kind: said once, not once per kind.
        const unfit = illegalReason(testDeckOf(deck, data), data);
        if (unfit) {
          const reason = `any kind: the deck ${unfit}`;
          refused.set(reason, (refused.get(reason) ?? 0) + 1);
          continue;
        }
        for (const [kind, copy] of damagedCopies(deck, precon, poolFor(precon.stock.identity), data, seed)) {
          if (copy.ok) {
            const illegal = illegalReason(copy.deck, data);
            if (illegal) throw new Error(`eval:precons: a ${DAMAGE_LABELS[kind]} copy ${illegal}.`);
            made.set(kind, (made.get(kind) ?? 0) + 1);
          } else {
            const reason = `${DAMAGE_LABELS[kind]}: ${copy.reason}`;
            refused.set(reason, (refused.get(reason) ?? 0) + 1);
          }
        }
      }
    }
    console.log(
      `${half}: ${count(own.length)} commanders, ${count(own.reduce((n, p) => n + p.upgraded.length, 0))} upgraded decks, ` +
        `${count(decks)} decks to damage (stock lists included); a real upgrade changes ${median(own.map((p) => p.changed))} spells at the median.`,
    );
    console.log(`  damaged copies: ${DAMAGE_KINDS.map((kind) => `${DAMAGE_LABELS[kind]} ${count(made.get(kind) ?? 0)}`).join(', ')}`);
    for (const [reason, n] of [...refused].sort(([, a], [, b]) => b - a)) console.log(`  not done, ${reason}: ${count(n)}`);
  }
  if (splitFile) console.log(checkSplit(precons, splitFile));
}

/**
 * Checks the precons' halves against a saved split and says how they compare; fails when a commander changed half, since
 * the final half is then no longer clean.
 */
export function checkSplit(precons: readonly Pick<Precon, 'key' | 'half'>[], splitFile: string): string {
  const differences = splitDifferences(precons, JSON.parse(readFileSync(splitFile, 'utf8')) as SplitFile);
  if (differences.otherHalf.length > 0)
    throw new Error(
      `${differences.otherHalf.length} commanders are in the other half than ${path.basename(splitFile)} says; the final half is no longer clean.`,
    );
  return (
    `split against ${path.basename(splitFile)}: no commander in the other half, ` +
    `${differences.onlyHere.length} only in this snapshot, ${differences.onlySaved.length} only in the saved file.`
  );
}
