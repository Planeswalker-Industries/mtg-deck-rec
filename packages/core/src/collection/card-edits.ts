import type { CardId } from '../contract';

/**
 * Where each edited card of the collection on screen stands. The screen changes at once and the write follows after a
 * pause, so a card can have a change waiting, writes on their way, or both. A card in none of these has no entry, and
 * an empty map means everything has settled. Pure: the page keeps the timers, the promises and the items it draws.
 *
 * `T` is the page's item for a card, with its printings; only its count is read here.
 */
export interface Counted {
  quantity: number;
}

/** A new count that is written after a short pause, so tapping + five times is one write. */
export interface WaitingCount<T extends Counted> {
  state: 'waiting';
  /** The card as it will be written. */
  item: T;
  /** The card before its first unwritten change (null: not in the collection): what edits derive from and a failure goes back to. */
  before: T | null;
}

/** A card taken out entirely, still waiting so it can be undone. */
export interface WaitingRemoval<T extends Counted> {
  state: 'removed';
  item: T;
  before: T | null;
  /** The card as it stood when it was taken out, which Undo puts back: not `before` when a count was entered just ahead of it. */
  undoTo: T;
}

export type WaitingEdit<T extends Counted> = WaitingCount<T> | WaitingRemoval<T>;

/** Writes of one card on their way, oldest first: a second count can be sent while the first is still being written. */
export interface WritingEdit<T extends Counted> {
  state: 'writing';
  writes: readonly [T, ...T[]];
  /** The last count known to be saved, which the screen goes back to when the last write fails. */
  saved: T | null;
  /** A newer change waiting behind them. */
  next: WaitingEdit<T> | null;
}

export type CardEdit<T extends Counted> = WaitingEdit<T> | WritingEdit<T>;

/**
 * Whether there is a collection to edit. `none` is the empty page before its first card is saved; `unannounced` has a
 * saved card the rest of the page hasn't been told of, because telling it takes the empty page (and this editor) away.
 */
export type CollectionStart = 'existing' | 'none' | 'unannounced' | 'announced';

export interface CollectionEdits<T extends Counted> {
  start: CollectionStart;
  cards: ReadonlyMap<CardId, CardEdit<T>>;
}

export function startEdits<T extends Counted>(starting: boolean): CollectionEdits<T> {
  return { start: starting ? 'none' : 'existing', cards: new Map() };
}

/** Nothing waiting and nothing being written: only then may the page take a reloaded collection or be told of a first card. */
export const editsSettled = <T extends Counted>(edits: CollectionEdits<T>): boolean => edits.cards.size === 0;

const waitingOf = <T extends Counted>(edit: CardEdit<T> | undefined): WaitingEdit<T> | null =>
  edit?.state === 'writing' ? edit.next : (edit ?? null);

/** The cards with a change still waiting for its pause or its Undo. */
export const waitingCards = <T extends Counted>(edits: CollectionEdits<T>): CardId[] =>
  [...edits.cards].filter(([, edit]) => waitingOf(edit) !== null).map(([cardId]) => cardId);

function withEdit<T extends Counted>(edits: CollectionEdits<T>, cardId: CardId, edit: CardEdit<T> | null): CollectionEdits<T> {
  const cards = new Map(edits.cards);
  if (edit) cards.set(cardId, edit);
  else cards.delete(cardId);
  return { ...edits, cards };
}

/** Puts a waiting change in place, or takes it away, leaving the card's writes on their way alone. */
function withWaiting<T extends Counted>(edits: CollectionEdits<T>, cardId: CardId, next: WaitingEdit<T> | null): CollectionEdits<T> {
  const edit = edits.cards.get(cardId);
  return withEdit(edits, cardId, edit?.state === 'writing' ? { ...edit, next } : next);
}

/**
 * The player set a card's count. `shown` is the card on screen, null when it isn't there; `atQuantity` makes the item at
 * the new count from the one it is given. Null when the count is already that.
 *
 * Consecutive changes become one write, so each derives from the item before the first of them: reducing a count and
 * raising it again doesn't turn foils into plain copies.
 */
export function enterCount<T extends Counted>(
  edits: CollectionEdits<T>,
  cardId: CardId,
  shown: T | null,
  quantity: number,
  atQuantity: (base: T | null) => T,
): { edits: CollectionEdits<T>; waiting: WaitingEdit<T> } | null {
  if ((shown?.quantity ?? 0) === quantity) return null;
  const owned = shown && shown.quantity > 0 ? shown : null;
  const pending = waitingOf(edits.cards.get(cardId));
  const before = pending ? pending.before : owned;
  const item = atQuantity(before ?? shown);
  const waiting: WaitingEdit<T> =
    quantity === 0 && owned ? { state: 'removed', item, before, undoTo: owned } : { state: 'waiting', item, before };
  return { edits: withWaiting(edits, cardId, waiting), waiting };
}

/**
 * Undo of a removal, and only of that: a count entered just before it that was never written waits again (`waits`).
 * Null once the removal is being written, or when a newer count replaced it.
 */
export function undoRemoval<T extends Counted>(
  edits: CollectionEdits<T>,
  cardId: CardId,
): { edits: CollectionEdits<T>; item: T; waits: boolean } | null {
  const removal = waitingOf(edits.cards.get(cardId));
  if (removal?.state !== 'removed') return null;
  const { before, undoTo: item } = removal;
  const waits = before?.quantity !== item.quantity;
  return { edits: withWaiting(edits, cardId, waits ? { state: 'waiting', item, before } : null), item, waits };
}

/**
 * The card's waiting change goes to be written, behind any already on its way. Null when none waits. `item` is null when
 * there is nothing to write: a card added to an empty page and taken out again, with no collection to take it out of.
 */
export function startWrite<T extends Counted>(
  edits: CollectionEdits<T>,
  cardId: CardId,
): { edits: CollectionEdits<T>; item: T | null } | null {
  const edit = edits.cards.get(cardId);
  const waiting = waitingOf(edit);
  if (!waiting) return null;
  const { item, before } = waiting;
  if (edits.start === 'none' && edit?.state === 'removed' && before === null) return { edits: withEdit(edits, cardId, null), item: null };
  const writing: WritingEdit<T> =
    edit?.state === 'writing'
      ? { ...edit, writes: [...edit.writes, item], next: null }
      : { state: 'writing', writes: [item], saved: before, next: null };
  return { edits: withEdit(edits, cardId, writing), item };
}

export interface FinishedWrite<T extends Counted> {
  edits: CollectionEdits<T>;
  /** Set when the screen must go back, to the last count that did save (null: the card leaves the screen). */
  rollBack: { to: T | null } | null;
  /** True when the rest of the page can now be told there is a collection. */
  announce: boolean;
}

/**
 * The card's oldest write ended. A failure puts the screen back only when it is the card's last word: a later write
 * still on its way may yet save, and a newer change still waiting stays on screen with the saved count to go back to.
 */
export function finishWrite<T extends Counted>(edits: CollectionEdits<T>, cardId: CardId, ok: boolean): FinishedWrite<T> {
  const edit = edits.cards.get(cardId);
  if (edit?.state !== 'writing') return { edits, rollBack: null, announce: false };
  const [written, second, ...later] = edit.writes;
  const saved = !ok ? edit.saved : written.quantity > 0 ? written : null;

  let after: CardEdit<T> | null;
  if (second) after = { ...edit, writes: [second, ...later], saved };
  else if (edit.next) after = ok ? edit.next : { ...edit.next, before: saved };
  else after = null;

  const start = ok && edits.start !== 'existing' ? 'unannounced' : edits.start;
  const left = withEdit({ ...edits, start }, cardId, after);
  const announce = start === 'unannounced' && editsSettled(left);
  return {
    edits: announce ? { ...left, start: 'announced' } : left,
    rollBack: !ok && after === null ? { to: saved } : null,
    announce,
  };
}
