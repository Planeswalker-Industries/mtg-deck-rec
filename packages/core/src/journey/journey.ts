import type { CardId, CardSummary, DeckCardEntry, DeckInput } from '../contract';
import { COMMANDER_DECK_SIZE } from '../formats/commander/validate';
import { decklistText, type DeckExportEntry } from '../parse/decklist-export';
import { isBasicLand } from './builder';
import type { FixMove, FixPair } from './fix';
import type { ListedPrinting } from './listed-printings';

/**
 * The deck journey: bring the deck to 100 (Add fills a short deck, Cut trims a long one), fix the Deck stats lines
 * with paired moves, replace weaker fits, then review the result. Each phase can be revisited; nothing touches the
 * decklist until the player commits the result.
 */
export type JourneyPhase = 'add' | 'cut' | 'fix' | 'replace' | 'review';

/** Every step, in the order a round can meet them. A round runs only the steps its starting deck needs (`phasesFor`). */
export const JOURNEY_PHASES: readonly JourneyPhase[] = ['add', 'cut', 'fix', 'replace', 'review'];

/** The steps every round runs, once the deck is at 100. */
const SHARED_PHASES: readonly JourneyPhase[] = ['fix', 'replace', 'review'];
const SHORT_DECK_PHASES: readonly JourneyPhase[] = ['add', ...SHARED_PHASES];
const LONG_DECK_PHASES: readonly JourneyPhase[] = ['cut', ...SHARED_PHASES];

/**
 * The steps of a round, by the size of the deck it starts from (commanders included): Add only under 100, Cut only over
 * it, neither at 100. Fixed for the round, so the steps don't change under the player as the deck does.
 */
export function phasesFor(size: number): readonly JourneyPhase[] {
  if (size < COMMANDER_DECK_SIZE) return SHORT_DECK_PHASES;
  return size > COMMANDER_DECK_SIZE ? LONG_DECK_PHASES : SHARED_PHASES;
}

export interface JourneySwap {
  target: CardSummary;
  replacement: CardSummary;
  /** Picked from Finish's Upgrades, which are found for the deck without them (`deckBeforeUpgrades`). */
  upgrade?: true;
}

/** A replacement the player passed on for one card, so it isn't offered for that card again this round. */
export interface DeclinedSwap {
  targetId: CardId;
  replacementId: CardId;
}

export interface JourneyState {
  phase: JourneyPhase;
  /**
   * The furthest phase this round has opened. Going back to an earlier phase keeps it, so the player can return to
   * where they were without stepping through each phase again, as long as nothing upstream changed the deck.
   */
  reached: JourneyPhase;
  /** The deck this round started from. Re-analyzing starts a new round from the result. */
  base: DeckInput;
  /** One copy each; a card with several copies (basic lands) can be cut more than once. */
  cuts: CardSummary[];
  /** Recommended cuts the player chose to keep, so they aren't dealt again this round. */
  kept: CardId[];
  /** One copy each; a basic land can be added more than once (filling a short deck's holes). */
  adds: CardSummary[];
  /** Additions the player passed on, so the recomputed list doesn't offer them again. */
  declinedAdds: CardId[];
  swaps: JourneySwap[];
  /** Cards the player chose to keep in the Replace phase. */
  keptInReplace: CardId[];
  /** Replacements the player passed on in the Replace phase. */
  declinedSwaps: DeclinedSwap[];
  /** Fix's moves, one card in and one out each, in the order they were made. */
  fixes: FixMove[];
  /** Fix pairs the player skipped, so they aren't offered again this round. */
  declinedFixes: FixPair[];
  /**
   * Cards bought before the round began, one entry per copy (T099): a built deck's picks, which the round's spend
   * counts from the start. They are part of `base`, so cutting one refunds nothing, as for any card the round took.
   */
  bought: CardSummary[];
}

export type JourneyAction =
  | { type: 'cut'; card: CardSummary }
  | { type: 'uncut'; cardId: CardId }
  | { type: 'keep'; cardId: CardId }
  | { type: 'add'; card: CardSummary }
  | { type: 'unadd'; cardId: CardId }
  | { type: 'declineAdd'; cardId: CardId }
  | { type: 'swap'; target: CardSummary; replacement: CardSummary; upgrade?: true }
  | { type: 'unswap'; targetId: CardId }
  | { type: 'keepInReplace'; cardId: CardId }
  | { type: 'declineSwap'; targetId: CardId; replacementId: CardId }
  /** One Fix move: a card in and a card out, as one choice. */
  | { type: 'fix'; move: FixMove }
  | { type: 'declineFix'; inId: CardId; outId: CardId }
  /** Forgets the skipped Fix pairs, so a line the player skipped can be offered again (Finish's "Fix"). */
  | { type: 'retryFixes' }
  | { type: 'goto'; phase: JourneyPhase }
  | { type: 'reset'; base: DeckInput };

/** `bought`: the cards the deck was bought with before the round, a built deck's picks (T099). */
export function startJourney(base: DeckInput, bought: CardSummary[] = []): JourneyState {
  const phase = phasesFor(deckSize(base))[0] ?? 'fix';
  return {
    phase,
    reached: phase,
    base,
    cuts: [],
    kept: [],
    adds: [],
    declinedAdds: [],
    swaps: [],
    keptInReplace: [],
    declinedSwaps: [],
    fixes: [],
    declinedFixes: [],
    bought,
  };
}

/** A phase's place among every step, for telling earlier from later: a round's own steps keep this order. */
export const phaseIndex = (phase: JourneyPhase): number => JOURNEY_PHASES.indexOf(phase);

/** The steps of the round `state` is in. */
/**
 * The round's steps. A deck that falls short during a round that started full (an illegal card taken out with nothing
 * in its place) gets Add too, ahead of the rest, so the slot can be filled.
 */
export const roundPhases = (state: JourneyState): readonly JourneyPhase[] => {
  const phases = phasesFor(deckSize(state.base));
  return phases.includes('add') || openSlots(state) === 0 ? phases : ['add', ...phases];
};

/** The step after `phase` in the round, or null on the last one (or on a step the round doesn't run). */
export function nextPhase(state: JourneyState, phase: JourneyPhase = state.phase): JourneyPhase | null {
  const phases = roundPhases(state);
  const at = phases.indexOf(phase);
  return at < 0 ? null : (phases[at + 1] ?? null);
}

const without = <T>(list: readonly T[], value: T) => list.filter((v) => v !== value);
const withValue = <T>(list: readonly T[], value: T) => (list.includes(value) ? [...list] : [...list, value]);

/** Copies of a card in the base deck's main section. */
function baseCopies(base: DeckInput, cardId: CardId): number {
  return base.cards.filter((c) => c.section === 'main' && c.cardId === cardId).reduce((n, c) => n + c.quantity, 0);
}

/** How far the deck is below a full Commander deck: 0 at 100 or more. */
export function openSlots(state: JourneyState): number {
  return Math.max(0, COMMANDER_DECK_SIZE - deckSize(workingDeck(state)));
}

/** How many cards Cut must take out to bring the deck back to 100: 0 at or below a full deck. */
export function cutsNeeded(state: JourneyState): number {
  return Math.max(0, deckSize(workingDeck(state)) - COMMANDER_DECK_SIZE);
}

/**
 * Applies one choice. A swap only counts while the card it replaces is in the deck, so any change that takes a card out
 * (undoing the addition or the swap that brought it in, cutting it) also drops the swaps that were replacing it; a
 * swap chosen for a card that is no longer there is ignored.
 */
export function journeyReducer(state: JourneyState, action: JourneyAction): JourneyState {
  const next = reduce(state, action);
  return next === state ? next : pruneSwaps(next);
}

function reduce(state: JourneyState, action: JourneyAction): JourneyState {
  switch (action.type) {
    case 'cut': {
      const id = action.card.id;
      const alreadyCut = state.cuts.filter((c) => c.id === id).length;
      if (alreadyCut >= baseCopies(state.base, id)) return state;
      // A copy a Fix move already took out is not there to cut.
      if ((countsBeforeSwaps(state).get(id) ?? 0) <= 0) return state;
      return { ...state, cuts: [...state.cuts, action.card], kept: without(state.kept, id) };
    }
    case 'uncut': {
      const at = state.cuts.findIndex((c) => c.id === action.cardId);
      if (at < 0) return state;
      return { ...state, cuts: state.cuts.filter((_, i) => i !== at) };
    }
    case 'keep': {
      const cuts = state.cuts.filter((c) => c.id !== action.cardId);
      return { ...state, cuts, kept: withValue(state.kept, action.cardId) };
    }
    case 'add': {
      // Add stops at 100: past it a card only comes in for one going out (Fix, Swap).
      if (openSlots(state) === 0) return state;
      if (!isBasicLand(action.card) && state.adds.some((c) => c.id === action.card.id)) return state;
      return { ...state, adds: [...state.adds, action.card], declinedAdds: without(state.declinedAdds, action.card.id) };
    }
    case 'unadd': {
      // One copy, the latest added. A swap of the added card goes with it once no copy is left: pruneSwaps drops it.
      const at = state.adds.findLastIndex((c) => c.id === action.cardId);
      if (at < 0) return state;
      return { ...state, adds: state.adds.filter((_, i) => i !== at) };
    }
    case 'declineAdd':
      return { ...state, declinedAdds: withValue(state.declinedAdds, action.cardId) };
    case 'swap': {
      const swaps = state.swaps.filter((s) => s.target.id !== action.target.id);
      if ((mainCounts({ ...state, swaps }).get(action.target.id) ?? 0) <= 0) return state;
      return {
        ...state,
        swaps: [...swaps, { target: action.target, replacement: action.replacement, ...(action.upgrade ? { upgrade: true } : {}) }],
        keptInReplace: without(state.keptInReplace, action.target.id),
        // A replacement passed on and then swapped in after all (‹ back to it) is no longer declined for that card.
        declinedSwaps: state.declinedSwaps.filter((d) => d.targetId !== action.target.id || d.replacementId !== action.replacement.id),
      };
    }
    case 'unswap':
      return { ...state, swaps: state.swaps.filter((s) => s.target.id !== action.targetId) };
    case 'keepInReplace': {
      const swaps = state.swaps.filter((s) => s.target.id !== action.cardId);
      return { ...state, swaps, keptInReplace: withValue(state.keptInReplace, action.cardId) };
    }
    case 'declineSwap': {
      const { targetId, replacementId } = action;
      if (state.declinedSwaps.some((d) => d.targetId === targetId && d.replacementId === replacementId)) return state;
      return { ...state, declinedSwaps: [...state.declinedSwaps, { targetId, replacementId }] };
    }
    case 'fix': {
      const { move } = action;
      if ((countsBeforeSwaps(state).get(move.out.id) ?? 0) <= 0) return state;
      if (!isBasicLand(move.in) && copiesInDeck(state, move.in.id) > 0) return state;
      return { ...state, fixes: [...state.fixes, move] };
    }
    case 'declineFix': {
      const { inId, outId } = action;
      if (state.declinedFixes.some((d) => d.inId === inId && d.outId === outId)) return state;
      return { ...state, declinedFixes: [...state.declinedFixes, { inId, outId }] };
    }
    case 'retryFixes':
      return state.declinedFixes.length === 0 ? state : { ...state, declinedFixes: [] };
    case 'goto': {
      if (state.phase === action.phase) return state;
      const reached = phaseIndex(action.phase) > phaseIndex(state.reached) ? action.phase : state.reached;
      return { ...state, phase: action.phase, reached };
    }
    case 'reset':
      return startJourney(action.base);
  }
}

/** How many choices Undo can step back over in one round: far more than a round makes, with a bound on memory. */
export const UNDO_DEPTH = 100;

/** Whether an action is a choice Undo steps back over. Moving between steps isn't: Undo undoes choices, not tab clicks. */
export const isChoice = (action: JourneyAction): boolean => action.type !== 'goto';

/**
 * The undo stack after applying `actions` to `before`, which gave `after`: `before` goes on top when the actions made a
 * choice that changed the state, and the oldest entry drops off past UNDO_DEPTH.
 */
export function pushUndo(
  past: readonly JourneyState[],
  before: JourneyState,
  after: JourneyState,
  actions: readonly JourneyAction[],
): JourneyState[] {
  if (after === before || !actions.some(isChoice)) return [...past];
  return [...past, before].slice(-UNDO_DEPTH);
}

function addCopies(counts: Map<CardId, number>, cardId: CardId, quantity: number) {
  counts.set(cardId, (counts.get(cardId) ?? 0) + quantity);
}

/**
 * Main-deck copies before any swap: the base deck without its cuts, with the additions and Fix's moves. A Fix move
 * whose out card is no longer there is skipped, as a swap is.
 */
function countsBeforeSwaps(state: JourneyState): Map<CardId, number> {
  const main = new Map<CardId, number>();
  for (const entry of state.base.cards) if (entry.section === 'main') addCopies(main, entry.cardId, entry.quantity);
  for (const cut of state.cuts) addCopies(main, cut.id, -1);
  for (const card of state.adds) addCopies(main, card.id, 1);
  for (const move of state.fixes) {
    if ((main.get(move.out.id) ?? 0) <= 0) continue;
    addCopies(main, move.out.id, -1);
    addCopies(main, move.in.id, 1);
  }
  return main;
}

/**
 * The deck before any swap: the base deck without its cuts, with the additions and Fix's moves. The Swap phase deals its weaker fits
 * from this deck, so a card the player already swapped out stays on the list, marked with its replacement, and the
 * list stays the same however many swaps are picked from it.
 */
export function deckBeforeSwaps(state: JourneyState): DeckInput {
  return deckFromCounts(state, countsBeforeSwaps(state));
}

/** The swaps picked from Finish's Upgrades, in the order they were picked. */
export const upgradeSwaps = (state: JourneyState): JourneySwap[] => state.swaps.filter((s) => s.upgrade);

/** The deck with the picked upgrades taken back: what they are found for, so picking one doesn't change the ones on offer. */
export function deckBeforeUpgrades(state: JourneyState): DeckInput {
  return workingDeck({ ...state, swaps: state.swaps.filter((s) => !s.upgrade) });
}

/** Main-deck copies as the deck stands. A swap whose card is already gone is skipped. */
function mainCounts(state: JourneyState): Map<CardId, number> {
  const main = countsBeforeSwaps(state);
  for (const { target, replacement } of state.swaps) {
    if ((main.get(target.id) ?? 0) <= 0) continue;
    addCopies(main, target.id, -1);
    addCopies(main, replacement.id, 1);
  }
  return main;
}

/** Drops the swaps whose card is no longer in the deck, in the order they were chosen, as mainCounts skips them. */
function pruneSwaps(state: JourneyState): JourneyState {
  const main = countsBeforeSwaps(state);
  const swaps: JourneySwap[] = [];
  for (const swap of state.swaps) {
    if ((main.get(swap.target.id) ?? 0) <= 0) continue;
    addCopies(main, swap.target.id, -1);
    addCopies(main, swap.replacement.id, 1);
    swaps.push(swap);
  }
  return swaps.length === state.swaps.length ? state : { ...state, swaps };
}

/** Copies of a card in the main deck as it stands. */
export function copiesInDeck(state: JourneyState, cardId: CardId): number {
  return Math.max(0, mainCounts(state).get(cardId) ?? 0);
}

/** The deck with Fix's moves taken back: what Fix's pool is asked for, so one pool serves the moves made from it. */
export function deckBeforeFixes(state: JourneyState): DeckInput {
  return workingDeck({ ...state, fixes: [] });
}

/**
 * The cards this round brought in, which Fix never takes out again: additions, Fix's own in cards and swap
 * replacements. Basic lands are left out: their copies are all alike.
 */
export function roundAddedIds(state: JourneyState): CardId[] {
  const cards = [...state.adds, ...state.fixes.map((f) => f.in), ...state.swaps.map((s) => s.replacement)];
  return [...new Set(cards.filter((c) => !isBasicLand(c)).map((c) => c.id))];
}

/**
 * The deck as it stands: the base deck without its cuts, with the additions and Fix's moves, and with each swapped card replaced.
 * Sections other than main pass through untouched.
 */
export function workingDeck(state: JourneyState): DeckInput {
  return deckFromCounts(state, mainCounts(state));
}

function deckFromCounts(state: JourneyState, main: Map<CardId, number>): DeckInput {
  const cards: DeckCardEntry[] = state.base.cards.filter((c) => c.section !== 'main');
  for (const [cardId, quantity] of main) if (quantity > 0) cards.push({ cardId, quantity, section: 'main' });
  return { commanders: [...state.base.commanders], cards };
}

/**
 * One comparable value for a deck's contents: the same cards in any order give the same key. Lists made for a deck
 * remember its key, so they can be shown again rather than asked for again while the deck is unchanged.
 */
export function deckKey(deck: DeckInput): string {
  const main = new Map<CardId, number>();
  for (const entry of deck.cards) if (entry.section === 'main') addCopies(main, entry.cardId, entry.quantity);
  const cards = [...main].filter(([, quantity]) => quantity > 0).sort(([a], [b]) => a - b);
  return `${[...deck.commanders].sort((a, b) => a - b).join(',')}|${cards.map(([id, quantity]) => `${id}x${quantity}`).join(',')}`;
}

export interface DeckChange {
  cardId: CardId;
  quantity: number;
}

/** What changed in the main deck between two versions of it: net copies removed and added. */
export function deckDiff(before: DeckInput, after: DeckInput): { removed: DeckChange[]; added: DeckChange[] } {
  const net = new Map<CardId, number>();
  for (const entry of before.cards) if (entry.section === 'main') addCopies(net, entry.cardId, -entry.quantity);
  for (const entry of after.cards) if (entry.section === 'main') addCopies(net, entry.cardId, entry.quantity);
  const removed: DeckChange[] = [];
  const added: DeckChange[] = [];
  for (const [cardId, quantity] of net) {
    if (quantity < 0) removed.push({ cardId, quantity: -quantity });
    else if (quantity > 0) added.push({ cardId, quantity });
  }
  return { removed, added };
}

/** Copies in the deck, commanders included: 100 for a complete Commander deck. */
export function deckSize(deck: DeckInput): number {
  return deck.commanders.length + deck.cards.filter((c) => c.section === 'main').reduce((n, c) => n + c.quantity, 0);
}

/**
 * A clean decklist for a deck, in the Commander / Companion / Deck layout the parser reads back. Like a saved deck,
 * only the commanders, the companion and the main deck survive. `nameOf` returns null for a card it doesn't know, which is left out rather
 * than written as a line the parser would reject. A card in `listed` keeps the printing its line named (v51).
 */
export function decklistFor(
  deck: DeckInput,
  nameOf: (cardId: CardId) => string | null,
  listed: ReadonlyMap<CardId, ListedPrinting> = new Map(),
): string {
  return decklistText(deckEntriesFor(deck, nameOf, listed), { withPrintings: true });
}

/** The same cards as export entries, for the formats other sites read. */
export function deckEntriesFor(
  deck: DeckInput,
  nameOf: (cardId: CardId) => string | null,
  listed: ReadonlyMap<CardId, ListedPrinting> = new Map(),
): DeckExportEntry[] {
  const entry = (cardId: CardId, quantity: number, commander: boolean, companion = false): DeckExportEntry[] => {
    const name = nameOf(cardId);
    const printing = listed.get(cardId);
    return name === null
      ? []
      : [
          {
            name,
            quantity,
            commander,
            ...(companion ? { companion } : {}),
            ...(printing ? { setCode: printing.setCode, collectorNumber: printing.collectorNumber } : {}),
          },
        ];
  };
  const companion = deck.cards.find((c) => c.section === 'companion');
  return [
    ...deck.commanders.flatMap((id) => entry(id, 1, true)),
    ...(companion ? entry(companion.cardId, 1, false, true) : []),
    ...deck.cards.filter((c) => c.section === 'main').flatMap((c) => entry(c.cardId, c.quantity, false)),
  ];
}
