import { KEEP_MAX_LANDS, KEEP_MIN_LANDS, OPENING_HAND_CARDS } from '@mtg/core/journey';
import { isFrontLand, seededRandom } from '@mtg/core/scoring';
import type { Data } from './eval-holdout';
import type { TestDeck } from './eval-precons';

/**
 * The opening-turns simulation of the deck-health checks (T132): a seeded player draws a deck's opening hand and plays
 * its first turns alone, many times, and the outcomes say how the deck's mana worked: lands on time, colours, early
 * plays, when the commanders were cast. Pure: cards in, outcomes out. A card is read as what it does (`SimCard`: types,
 * cost, the mana it makes or finds, whether it enters tapped); nothing here can carry a play rate, a score or a target.
 *
 * What is played: an opening 7, one free mulligan and then London mulligans, kept by the mana base's keep rule; a draw
 * every turn (multiplayer); one land a turn; tapped lands and mana creatures make mana a turn late, other mana
 * permanents at once; costs paid pip by pip (a hybrid pip by either colour, a Phyrexian pip with life, {C} with
 * colourless only); a land search puts lands from the library onto the battlefield; a land that returns a land to hand
 * does; commanders are cast from the command zone; the hand is cut to seven at the end of a turn.
 *
 * What is left out, so read the outcomes as a mana test, not a game: card draw and every other effect of a spell,
 * interaction, opponents, combat, rituals, Treasures and other mana made once, cost reduction and alternative costs,
 * conditions (a land that may enter tapped enters untapped; "activate only if" makes one mana), haste, and a land's own
 * search that costs mana. X is paid as 0 and {2/W} as its colour. A land search happens once, when its card is cast or
 * its land played; one that costs mana to use is paid with the card. Mana a card's text doesn't spell out (Gaea's
 * Cradle, a Treasure maker) is one mana a turn. Overstated: a permanent that doesn't untap by itself (Mana Vault, Grim
 * Monolith) makes its mana every turn, and a land that costs lands (Lotus Field) costs none. The player is a fixed,
 * simple one: mana first, then the commanders, then the dearest spell the mana pays for.
 */

/** Turns played: an eight-mana commander on curve is still cast, and the outcomes read no turn past the sixth. */
export const SIM_TURNS = 8;
/** The first mulligan draws seven again and puts nothing back (CR 103.5c, multiplayer). */
const FREE_MULLIGANS = 1;
/** After this many mulligans any hand is kept: five cards, as few as a player goes down to in practice. */
const MAX_MULLIGANS = 3;
/** A hand that must put cards back keeps this many lands and puts the rest back before its spells. */
const LANDS_KEPT_ON_BOTTOMING = 3;
/**
 * The maximum hand size at the end of a turn (CR 402.2). Not `OPENING_HAND_CARDS`: a separate rule that happens to be
 * seven too (Reliquary Tower changes this one, not the opening draw).
 */
const MAX_HAND_CARDS = 7;
/** A land drop missed on any turn up to this one counts: four lands on time is what most curves are built on. */
export const LAND_DROP_TURNS = 4;
/** Mana spent is read at these turns: the early game, and the turn a deck's bigger spells arrive. */
export const SPENT_BY_TURNS = [3, 6] as const;
/** A first play is looked for by these turns: a deck that has done nothing by turn three is behind. */
export const PLAY_BY_TURNS = [2, 3] as const;
/**
 * Games played per deck: each outcome's noise between two seeds stays within a fifth of the typical difference between
 * a stock precon and an upgraded one (development half, 2026-12-18). Missed land drops set it: 0.20 of that difference
 * at 8,000 games, so 10,000; the other outcomes need 3,500 or fewer.
 */
export const GAMES_PER_DECK = 10_000;

// Colours as bits, in WUBRGC order.
const BIT: Readonly<Record<string, number>> = { W: 1, U: 2, B: 4, R: 8, G: 16, C: 32 };
const COLOURLESS = 32;
const EVERY_MANA = 63;
const LAND_TYPE_BITS: readonly (readonly [RegExp, number])[] = [
  [/\bPlains\b/, 1],
  [/\bIsland\b/, 2],
  [/\bSwamp\b/, 4],
  [/\bMountain\b/, 8],
  [/\bForest\b/, 16],
];
const NUMBER_WORDS: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const popcount = (mask: number) => {
  let n = 0;
  for (let m = mask; m > 0; m >>= 1) n += m & 1;
  return n;
};
/** How many needs a unit of mana can meet, colourless-only first: the order mana is spent in, least useful first. */
const FLEXIBILITY: readonly number[] = Array.from({ length: EVERY_MANA + 1 }, (_, mask) => (mask === COLOURLESS ? 0 : popcount(mask)));

/** One way to pay for a card. */
export interface SimCost {
  /** Mana any unit pays. */
  generic: number;
  /** One colour mask per coloured (or {C}) symbol: any colour in the mask pays it. */
  pips: readonly number[];
  /** `generic` plus the pips. */
  total: number;
}

/** A land search: what it can find and where the lands go. */
export interface SimSearch {
  /** The basic land types it can find, as colour bits ({C} for Wastes); every bit with `basicOnly` off: any land. */
  finds: number;
  basicOnly: boolean;
  /** Lands put onto the battlefield. */
  count: number;
  /** Lands put into the hand beside them (Cultivate). */
  toHand: number;
  tapped: boolean;
}

/** A card as the simulation plays it: what it does and nothing else. */
export interface SimCard {
  /** Its front face is a land: played as the turn's land drop. */
  land: boolean;
  /** A spell with a land on its back (a modal double-faced card): cast, or played as a land when no land is in hand. */
  landBack: boolean;
  basic: boolean;
  /** A land's basic land types as colour bits ({C} for Wastes): what a land search can find it by. */
  landTypes: number;
  /** The ways to cast it, dearest first (a split card has two); none for a land or a card without a mana cost. */
  costs: readonly SimCost[];
  /** A creature's mana waits a turn. */
  creature: boolean;
  /** The mana it makes each turn once in play (as a land, for a `landBack` card): one colour mask per mana. */
  makes: readonly number[];
  entersTapped: boolean;
  /** A land that returns a land to its owner's hand when it enters. */
  returnsLand: boolean;
  /** Its land search; on a land, the land is given up for what it finds (a fetch land). */
  search: SimSearch | null;
}

/** What `readCard` reads a card from: its printed fields, the catalog's mana fields and its rules text. */
export interface CardSource {
  typeLine: string;
  /** Scryfall's notation, a split card's halves joined by ' // '. */
  manaCost: string;
  layout?: string | undefined;
  /** WUBRGC letters of the mana it can add. */
  producedMana?: string | undefined;
  /** WUBRGC letters of the lands it can put onto the battlefield from the library. */
  findsMana?: string | undefined;
  findsBasicOnly?: boolean | undefined;
  /** Oracle text, lower case, every face. */
  text: string;
  /** A land that always enters tapped (Tagger `tapland`); a nonland card's own text is read instead. */
  entersTapped: boolean;
}

const maskOf = (letters: string | undefined) => [...(letters ?? '')].reduce((mask, c) => mask | (BIT[c.toUpperCase()] ?? 0), 0);

/** A mana cost's castable halves, dearest first. X, Y and Z are 0, a Phyrexian symbol is free, {2/W} is paid as {W}. */
export function readCosts(manaCost: string, extra?: Pick<SimCost, 'generic' | 'pips'>): SimCost[] {
  if (manaCost.trim() === '') return [];
  return manaCost
    .split(' // ')
    .map((half) => {
      let generic = extra?.generic ?? 0;
      const pips = [...(extra?.pips ?? [])];
      for (const [, raw = ''] of half.matchAll(/\{([^}]+)\}/g)) {
        const symbol = raw.toUpperCase();
        if (/^\d+$/.test(symbol)) generic += Number(symbol);
        else if (/^[XYZ]$/.test(symbol)) continue;
        else if (symbol === 'S') generic += 1;
        else {
          const parts = symbol.split('/');
          if (parts.includes('P')) continue;
          const mask = parts.reduce((m, part) => m | (BIT[part] ?? 0), 0);
          if (mask !== 0) pips.push(mask);
        }
      }
      return { generic, pips, total: generic + pips.length };
    })
    .sort((a, b) => b.total - a.total);
}

/** Rules text without reminder text and quoted abilities: what is left is the card's own. */
const ownText = (text: string) => text.replace(/\([^)]*\)/g, '').replace(/"[^"]*"/g, '');

/** Mana symbols in an ability's cost, {T} and {Q} aside. */
function manaIn(cost: string): { generic: number; pips: number[] } {
  let generic = 0;
  const pips: number[] = [];
  for (const [, symbol = ''] of cost.matchAll(/\{([^}]+)\}/g)) {
    if (symbol === 't' || symbol === 'q') continue;
    if (/^\d+$/.test(symbol)) generic += Number(symbol);
    else {
      const mask = symbol.split('/').reduce((m, part) => m | (BIT[part.toUpperCase()] ?? 0), 0);
      if (mask !== 0) pips.push(mask);
      else generic += 1;
    }
  }
  return { generic, pips };
}

/** The units an "add …" effect makes; one of the card's colours when the amount isn't spelled out. */
function unitsOf(effect: string, produced: number): number[] {
  if (/for each|equal to|\bx\b|that much|amount/.test(effect)) return [produced];
  const word = /\b(one|two|three|four|five) mana\b/.exec(effect)?.[1];
  if (word) return Array<number>(NUMBER_WORDS[word] ?? 1).fill(produced);
  const units: number[] = [];
  for (const choice of effect.split(/,| or /)) {
    let i = 0;
    for (const [, letter = ''] of choice.matchAll(/\{([wubrgc])\}/g)) {
      units[i] = (units[i] ?? 0) | (BIT[letter.toUpperCase()] ?? 0);
      i++;
    }
  }
  return units.length > 0 ? units : [produced];
}

const TAP_FOR_MANA = /([^\n.:]*\{t\}[^\n.:]*): add ([^.\n]*)(\. activate only)?/g;

/**
 * The mana a permanent makes each turn, from its rules text: its best tap ability, less the mana that ability costs. An
 * ability that gives the card up makes mana once and counts for nothing; text that can't be read is one mana.
 */
export function manaMade(text: string, producedMana: string | undefined): number[] {
  const produced = maskOf(producedMana);
  if (produced === 0) return [];
  const own = ownText(text);
  let best: number[] = [];
  let read = false;
  let once = /sacrifice this [^:.\n]*: add /.test(own);
  for (const [, cost = '', effect = '', conditional] of own.matchAll(TAP_FOR_MANA)) {
    if (cost.includes('sacrifice')) {
      once = true;
      continue;
    }
    read = true;
    const units = conditional ? [produced] : unitsOf(effect, produced);
    const paid = manaIn(cost);
    const net = units.slice(0, Math.max(1, units.length - paid.generic - paid.pips.length));
    if (net.length > best.length) best = net;
  }
  if (!read) return once ? [] : [produced];
  return best.length > 1 ? best : [produced];
}

const LAND_SEARCH = /([^\n.]*?)search your library for ([^.\n]+?) onto the battlefield( tapped)?([^.\n]*)/g;
const FINDS_LAND = /\bland cards?\b|\b(plains|island|swamp|mountain|forest)\b/;

/** A card's land search as its text spells it, with the mana its ability costs; null when the text holds none. */
function readSearch(text: string, source: CardSource): { search: SimSearch; activation: string | null } | null {
  const finds = maskOf(source.findsMana);
  if (finds === 0) return null;
  const basicOnly = source.findsBasicOnly === true;
  for (const [, before = '', found = '', tapped, after = ''] of ownText(text).matchAll(LAND_SEARCH)) {
    if (!FINDS_LAND.test(found)) continue;
    const one = /\bput one$/.test(found);
    const many = /^(?:up to )?(two|three|four|five)\b/.exec(found)?.[1];
    const count = one ? 1 : many ? (NUMBER_WORDS[many] ?? 1) : / and an? /.test(found) ? 2 : 1;
    const colon = before.lastIndexOf(':');
    return {
      search: { finds, basicOnly, count, toHand: one && /other into your hand/.test(after) ? 1 : 0, tapped: tapped !== undefined },
      activation: colon >= 0 ? before.slice(0, colon) : null,
    };
  }
  // The catalog says it finds lands and the text reads another way: the commonest search, one tapped land.
  return { search: { finds, basicOnly, count: 1, toHand: 0, tapped: true }, activation: null };
}

/** A card as the simulation plays it, read from its printed fields and rules text. */
export function readCard(source: CardSource): SimCard {
  const faces = source.typeLine.split(' // ');
  const front = faces[0] ?? source.typeLine;
  const land = isFrontLand(source.typeLine);
  const backIsLand = !land && faces.slice(1).some((face) => /\bLand\b/.test(face));
  const landBack = backIsLand && (source.layout === undefined || source.layout === 'modal_dfc');
  // A card that transforms into a land makes its mana only once it has flipped: none here.
  const flipsToLand = backIsLand && !landBack;
  const permanent = !/\b(Instant|Sorcery)\b/.test(front);
  const own = ownText(source.text);
  const makes = flipsToLand || !(land || landBack || permanent) ? [] : manaMade(source.text, source.producedMana);
  const found = landBack || flipsToLand ? null : readSearch(source.text, source);
  const activation = found?.activation ? manaIn(found.activation) : null;
  const costsMana = activation !== null && activation.generic + activation.pips.length > 0;
  const basic = land && /\bBasic\b/.test(front);
  const typed = LAND_TYPE_BITS.reduce((mask, [type, bit]) => (type.test(front) ? mask | bit : mask), 0);
  return {
    land,
    landBack,
    basic,
    landTypes: land ? (typed === 0 && basic ? COLOURLESS : typed) : 0,
    costs: land ? [] : readCosts(source.manaCost, costsMana ? activation : undefined),
    creature: /\bCreature\b/.test(front),
    makes,
    entersTapped: land ? source.entersTapped : /this (?:artifact|creature|enchantment|land|permanent) enters tapped(?! unless)/.test(own),
    returnsLand: land && /return a land you control to its owner's hand/.test(own),
    // A land's search that costs mana is left out: the land just makes its mana.
    search: found && !(land && costsMana) ? found.search : null,
  };
}

/** A deck as the simulation plays it: the commanders in the command zone and the cards of the library. */
export interface SimDeck {
  commanders: readonly SimCard[];
  library: readonly SimCard[];
}

/** What happened over a deck's games. */
export interface SimOutcomes {
  /** Share of games with a land drop missed on a turn up to `LAND_DROP_TURNS`. */
  missedLandDrop: number;
  /** Of the spells in hand and commanders a turn's mana was enough for, the share its colours couldn't pay. */
  colourTrouble: number;
  /** Mean mana spent by the end of turn 3. */
  manaSpentBy3: number;
  /** Mean mana spent by the end of turn 6. */
  manaSpentBy6: number;
  /** Share of games with a spell cast by turn 2. */
  playBy2: number;
  /** Share of games with a spell cast by turn 3. */
  playBy3: number;
  /** Mean turn a commander is cast, over the commanders; one never cast counts as the turn after the last. */
  commanderTurn: number;
  /** Mean mana made and left unspent by the end of turn 6. */
  unspentMana: number;
}

export const SIM_OUTCOMES = [
  'missedLandDrop',
  'colourTrouble',
  'manaSpentBy3',
  'manaSpentBy6',
  'playBy2',
  'playBy3',
  'commanderTurn',
  'unspentMana',
] as const satisfies readonly (keyof SimOutcomes)[];

// The player's order of play: mana first, then a commander, then the dearest spell.
const RAMP_RANK = 2000;
const COMMANDER_RANK = 1000;
// A land's worth as the turn's land drop: entering the way the turn wants, then a colour the deck lacks, then more mana.
const DROP_ENTRY_SCORE = 100;
const DROP_COLOUR_SCORE = 8;
// A found land's worth: a colour the deck lacks before one it has.
const FOUND_NEW_COLOUR_SCORE = 4;

interface Piece {
  card: SimCard;
  /** Its place among the commanders, or -1. */
  commander: number;
  rank: number;
  minTotal: number;
  /** The colours its mana can be. */
  colours: number;
  /** As a land drop: the colours it brings and whether they come tapped. */
  dropColours: number;
  dropTapped: boolean;
}

function pieceOf(card: SimCard, commander: number): Piece {
  const colours = card.makes.reduce((mask, unit) => mask | unit, 0);
  const totals = card.costs.map((cost) => cost.total);
  const ramp = !card.land && !card.landBack && (card.makes.length > 0 || card.search !== null);
  return {
    card,
    commander,
    rank: (ramp ? RAMP_RANK : 0) + (commander >= 0 ? COMMANDER_RANK : 0) + Math.max(0, ...totals),
    minTotal: totals.length > 0 ? Math.min(...totals) : Infinity,
    colours,
    dropColours: card.search ? card.search.finds : colours,
    dropTapped: card.search ? card.search.tapped : card.entersTapped,
  };
}

/**
 * Plays `games` games of `deck` from `seed` and returns what happened. The same deck, games and seed give the same
 * numbers.
 */
export function simulate(deck: SimDeck, games: number, seed: number): SimOutcomes {
  const random = seededRandom(seed);
  const library = deck.library.map((card) => pieceOf(card, -1));
  const commanders = deck.commanders.map((card, i) => pieceOf(card, i));
  const size = library.length;
  const wanted = [...library, ...commanders].reduce((mask, p) => p.card.costs.reduce((m, c) => c.pips.reduce((a, b) => a | b, m), mask), 0);
  const order = library.map((_, i) => i);
  const inLibrary = new Uint8Array(size);
  const shuffled = Math.min(size, OPENING_HAND_CARDS + SIM_TURNS);

  let hand: Piece[] = [];
  const field: Piece[] = [];
  const arriving: Piece[] = [];
  const pool: number[] = [];
  let avail: number[] = [];
  let landsOut = 0;
  let gained = false;

  const insertUnit = (units: number[], mask: number) => {
    const flex = FLEXIBILITY[mask] ?? 0;
    let at = units.length;
    while (at > 0 && (FLEXIBILITY[units[at - 1] ?? 0] ?? 0) > flex) at--;
    units.splice(at, 0, mask);
  };
  const removeUnit = (units: number[], mask: number) => {
    const at = units.indexOf(mask);
    if (at >= 0) units.splice(at, 1);
  };

  // Paying: each pip is matched to a unit that can pay it (augmenting paths, so a hybrid pip never strands another),
  // then generic mana takes the least flexible units left.
  const owner: number[] = [];
  const seen: number[] = [];
  let stamp = 0;
  let units: number[] = [];
  let pips: readonly number[] = [];
  const augment = (pip: number): boolean => {
    const need = pips[pip] ?? 0;
    for (let i = 0; i < units.length; i++) {
      if (((units[i] ?? 0) & need) === 0 || seen[i] === stamp) continue;
      seen[i] = stamp;
      const held = owner[i] ?? -1;
      if (held < 0 || augment(held)) {
        owner[i] = pip;
        return true;
      }
    }
    return false;
  };
  const matched = (from: number[], cost: SimCost): boolean => {
    if (cost.total > from.length) return false;
    units = from;
    pips = cost.pips;
    for (let i = 0; i < from.length; i++) owner[i] = -1;
    for (let pip = 0; pip < pips.length; pip++) {
      stamp++;
      if (!augment(pip)) return false;
    }
    return true;
  };
  /** Pays `cost` from `from`, taking the units out; false and nothing taken when it can't be paid. */
  const pay = (from: number[], cost: SimCost): boolean => {
    if (!matched(from, cost)) return false;
    let generic = cost.generic;
    let kept = 0;
    for (let i = 0; i < from.length; i++) {
      if ((owner[i] ?? -1) >= 0) continue;
      if (generic > 0) generic--;
      else from[kept++] = from[i] ?? 0;
    }
    from.length = kept;
    return true;
  };
  const payAny = (from: number[], piece: Piece): number => {
    for (const cost of piece.card.costs) if (pay(from, cost)) return cost.total;
    return -1;
  };

  /** Puts a permanent into play; its mana counts now, or from the next turn when it comes tapped. */
  const enter = (piece: Piece, tapped: boolean) => {
    if (tapped) {
      arriving.push(piece);
      return;
    }
    field.push(piece);
    for (const unit of piece.card.makes) {
      insertUnit(pool, unit);
      insertUnit(avail, unit);
      gained = true;
    }
  };
  const coloursOut = () => {
    let have = 0;
    for (const unit of pool) have |= unit;
    for (const piece of arriving) have |= piece.colours;
    return have;
  };

  /** The library's best land for a search, or -1. */
  const findLand = (search: SimSearch): number => {
    const have = coloursOut();
    const anyLand = !search.basicOnly && search.finds === EVERY_MANA;
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < size; i++) {
      if (inLibrary[i] !== 1) continue;
      const piece = library[i];
      if (!piece) continue;
      const { card } = piece;
      if (!card.land || card.makes.length === 0 || card.returnsLand) continue;
      if (search.basicOnly ? !card.basic || (card.landTypes & search.finds) === 0 : !anyLand && (card.landTypes & search.finds) === 0)
        continue;
      const score = FOUND_NEW_COLOUR_SCORE * popcount(piece.colours & wanted & ~have) + popcount(piece.colours & wanted);
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    }
    return best;
  };
  const runSearch = (search: SimSearch) => {
    for (let k = 0; k < search.count + search.toHand; k++) {
      const at = findLand(search);
      const piece = library[at];
      if (!piece) return;
      inLibrary[at] = 0;
      if (k >= search.count) hand.push(piece);
      else {
        landsOut++;
        enter(piece, search.tapped || piece.card.entersTapped);
      }
    }
  };

  // The turn's castable things, in the player's order: the hand's spells and the commanders still waiting.
  let castable: (Piece | null)[] = [];
  const waiting: boolean[] = [];
  /** Mana the turn would spend from `from`, mana gained on the way aside: what a land drop is chosen by. */
  const wouldSpend = (from: number[]): number => {
    let spent = 0;
    for (const piece of castable) {
      if (!piece || piece.minTotal > from.length) continue;
      const paid = payAny(from, piece);
      if (paid > 0) spent += paid;
    }
    return spent;
  };

  /** Plays the turn's land; false when the hand holds none. */
  const playLand = (): boolean => {
    let real = false;
    for (const piece of hand) if (piece.card.land && !(piece.card.returnsLand && landsOut === 0)) real = true;
    let tapped = false;
    let untapped = false;
    const isCandidate = (piece: Piece) => (real ? piece.card.land && !(piece.card.returnsLand && landsOut === 0) : piece.card.landBack);
    for (const piece of hand) {
      if (!isCandidate(piece)) continue;
      if (piece.dropTapped) tapped = true;
      else untapped = true;
    }
    if (!tapped && !untapped) return false;
    // A land that comes tapped is played on the turn its mana wouldn't have been spent.
    const wantUntapped = tapped && untapped ? wouldSpend([...avail, EVERY_MANA]) > wouldSpend([...avail]) : true;
    const have = coloursOut();
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < hand.length; i++) {
      const piece = hand[i];
      if (!piece || !isCandidate(piece)) continue;
      const score =
        (piece.dropTapped === wantUntapped ? 0 : DROP_ENTRY_SCORE) +
        DROP_COLOUR_SCORE * popcount(piece.dropColours & wanted & ~have) +
        Math.max(1, piece.card.makes.length);
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    }
    const piece = hand[best];
    if (!piece) return false;
    hand.splice(best, 1);
    if (piece.card.search) {
      runSearch(piece.card.search);
      return true;
    }
    landsOut++;
    enter(piece, piece.card.entersTapped);
    if (piece.card.returnsLand) {
      // The land returned was tapped for mana first, so this turn's mana stays as it was.
      let back = -1;
      for (let i = 0; i < field.length; i++) {
        const other = field[i];
        if (!other?.card.land) continue;
        const current = field[back];
        if (
          !current ||
          Number(other.card.returnsLand) < Number(current.card.returnsLand) ||
          (other.card.returnsLand === current.card.returnsLand && other.card.makes.length < current.card.makes.length)
        )
          back = i;
      }
      const returned = field[back] ?? piece;
      if (returned === piece) arriving.splice(arriving.indexOf(piece), 1);
      else {
        field.splice(back, 1);
        for (const unit of returned.card.makes) removeUnit(pool, unit);
      }
      hand.push(returned);
      landsOut--;
    }
    return true;
  };

  const isLandCard = (piece: Piece) => piece.card.land || piece.card.landBack;
  /** The card a hand gives up first: its dearest spell, or a land when it holds nothing else or too many. */
  const worstCard = (lands: boolean): number => {
    let worst = -1;
    let worstCost = -1;
    for (let i = 0; i < hand.length; i++) {
      const piece = hand[i];
      if (!piece || isLandCard(piece) !== lands) continue;
      const cost = Math.min(piece.minTotal, Number.MAX_SAFE_INTEGER);
      if (cost > worstCost) {
        worst = i;
        worstCost = cost;
      }
    }
    return worst;
  };

  const total = { missed: 0, blocked: 0, affordable: 0, spent3: 0, spent6: 0, play2: 0, play3: 0, commanderTurn: 0, unspent: 0 };
  const [spentEarly, spentLate] = SPENT_BY_TURNS;
  const [playEarly, playLate] = PLAY_BY_TURNS;

  for (let game = 0; game < games; game++) {
    // The opening hand: seven cards, kept with the keep rule's lands, or after the last mulligan whatever it is.
    for (let mulligans = 0; ; mulligans++) {
      for (let i = 0; i < shuffled; i++) {
        const j = i + Math.floor(random() * (size - i));
        const swap = order[i] ?? 0;
        order[i] = order[j] ?? 0;
        order[j] = swap;
      }
      hand = [];
      for (let i = 0; i < Math.min(OPENING_HAND_CARDS, size); i++) {
        const piece = library[order[i] ?? 0];
        if (piece) hand.push(piece);
      }
      const lands = hand.filter(isLandCard).length;
      if ((lands >= KEEP_MIN_LANDS && lands <= KEEP_MAX_LANDS) || mulligans === MAX_MULLIGANS) {
        // London mulligan: a card to the bottom for each mulligan after the free one.
        for (let put = Math.max(0, mulligans - FREE_MULLIGANS); put > 0 && hand.length > 0; put--) {
          const tooManyLands = hand.filter(isLandCard).length > LANDS_KEPT_ON_BOTTOMING;
          let at = worstCard(tooManyLands);
          if (at < 0) at = worstCard(!tooManyLands);
          hand.splice(at, 1);
        }
        break;
      }
    }
    inLibrary.fill(1);
    for (const piece of hand) inLibrary[library.indexOf(piece)] = 0;
    // Cards put on the bottom stay in the library and are never drawn: the draws start after the seven looked at.
    let top = Math.min(OPENING_HAND_CARDS, size);
    field.length = 0;
    arriving.length = 0;
    pool.length = 0;
    landsOut = 0;
    for (let i = 0; i < commanders.length; i++) waiting[i] = true;
    let spent = 0;
    let unspent = 0;
    let missed = false;
    let firstPlay = SIM_TURNS + 1;
    let commanderTurns = 0;

    for (let turn = 1; turn <= SIM_TURNS; turn++) {
      for (const piece of arriving) {
        field.push(piece);
        for (const unit of piece.card.makes) insertUnit(pool, unit);
      }
      arriving.length = 0;
      avail = [...pool];
      while (top < size) {
        const at = order[top++] ?? 0;
        const piece = library[at];
        if (inLibrary[at] !== 1 || !piece) continue;
        inLibrary[at] = 0;
        hand.push(piece);
        break;
      }
      castable = [...hand.filter((piece) => piece.card.costs.length > 0), ...commanders.filter((_, i) => waiting[i])].sort(
        (a, b) => b.rank - a.rank,
      );
      if (!playLand() && turn <= LAND_DROP_TURNS) missed = true;

      // Colour trouble: what this turn's mana is enough for and its colours can't pay.
      for (const piece of castable) {
        if (!piece || piece.minTotal > avail.length) continue;
        if (piece.commander < 0 && !hand.includes(piece)) continue;
        total.affordable++;
        if (!piece.card.costs.some((cost) => matched(avail, cost))) total.blocked++;
      }

      for (let again = true; again;) {
        again = false;
        for (let i = 0; i < castable.length; i++) {
          const piece = castable[i];
          if (!piece || piece.minTotal > avail.length) continue;
          const at = piece.commander >= 0 ? -1 : hand.indexOf(piece);
          if (piece.commander < 0 && at < 0) {
            castable[i] = null;
            continue;
          }
          const paid = payAny(avail, piece);
          if (paid < 0) continue;
          castable[i] = null;
          spent += paid;
          if (turn < firstPlay) firstPlay = turn;
          if (piece.commander >= 0) {
            waiting[piece.commander] = false;
            commanderTurns += turn;
          } else hand.splice(at, 1);
          gained = false;
          const { card } = piece;
          if (!card.landBack && card.makes.length > 0) enter(piece, card.creature || card.entersTapped);
          if (!card.landBack && card.search) runSearch(card.search);
          if (gained) {
            again = true;
            break;
          }
        }
      }

      if (turn <= spentLate) unspent += avail.length;
      if (turn === spentEarly) total.spent3 += spent;
      if (turn === spentLate) total.spent6 += spent;
      while (hand.length > MAX_HAND_CARDS) {
        let at = worstCard(false);
        if (at < 0) at = worstCard(true);
        hand.splice(at, 1);
      }
    }

    for (let i = 0; i < commanders.length; i++) if (waiting[i]) commanderTurns += SIM_TURNS + 1;
    total.commanderTurn += commanders.length > 0 ? commanderTurns / commanders.length : 0;
    total.unspent += unspent;
    if (missed) total.missed++;
    if (firstPlay <= playEarly) total.play2++;
    if (firstPlay <= playLate) total.play3++;
  }

  const per = (n: number) => (games > 0 ? n / games : 0);
  return {
    missedLandDrop: per(total.missed),
    colourTrouble: total.affordable > 0 ? total.blocked / total.affordable : 0,
    manaSpentBy3: per(total.spent3),
    manaSpentBy6: per(total.spent6),
    playBy2: per(total.play2),
    playBy3: per(total.play3),
    commanderTurn: per(total.commanderTurn),
    unspentMana: per(total.unspent),
  };
}

/** What a deck's cards are read from: the eval data's cards and mana fields, the snapshot's rules text, the tapped lands. */
export type SimData = Pick<Data, 'cards' | 'mana' | 'basics'> & {
  /** Card id → oracle text, lower case (`SnapshotContent.text`). */
  text: ReadonlyMap<number, string>;
  /** Lands that always enter tapped (`LandEntry.tapped`). */
  tapped: ReadonlySet<number>;
};

/** Reads decks for the simulation, each card read once: the library is the deck's cards and its basics by colour. */
export function simDecks(data: SimData): (deck: Pick<TestDeck, 'commanderIds' | 'cardIds' | 'basics'>) => SimDeck {
  const read = new Map<number, SimCard>();
  const cardOf = (id: number): SimCard | null => {
    const known = read.get(id);
    if (known) return known;
    const summary = data.cards.get(id)?.summary;
    if (!summary) return null;
    const mana = data.mana.get(id);
    const card = readCard({
      typeLine: summary.typeLine,
      manaCost: summary.manaCost,
      layout: mana?.layout,
      producedMana: mana?.producedMana,
      findsMana: mana?.findsMana,
      findsBasicOnly: mana?.findsBasicOnly,
      text: data.text.get(id) ?? '',
      entersTapped: data.tapped.has(id),
    });
    read.set(id, card);
    return card;
  };
  const present = (card: SimCard | null): card is SimCard => card !== null;
  return (deck) => ({
    commanders: deck.commanderIds.map(cardOf).filter(present),
    library: [
      ...deck.cardIds.map(cardOf).filter(present),
      ...[...deck.basics].flatMap(([colour, count]) => {
        const basic = data.basics.get(colour);
        const card = basic ? cardOf(basic.summary.id) : null;
        return card ? Array<SimCard>(count).fill(card) : [];
      }),
    ],
  });
}
