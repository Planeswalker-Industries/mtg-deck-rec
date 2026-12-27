"use client";

import { useCallback, useRef, useState } from "react";
import type { CardId, CardSummary, PrintingChoice } from "@mtg/core/contract";
import {
  editsSettled,
  enterCount,
  finishWrite,
  setCardQuantity,
  startEdits,
  startWrite,
  undoRemoval,
  waitingCards,
  type CollectionEdits,
} from "@mtg/core/collection";
import { MAX_CARD_COPIES } from "@mtg/core/schemas";
import type { ExportNotice } from "@/components/ui/export-menu";
import { getApis } from "@/lib/api/client";
import { setBrowserPrintingChoice } from "@/lib/collection-display-prefs";
import { loadCollection, saveCollection, updateCollectionRows } from "@/lib/collection-store";
import { displayName } from "@/lib/cards";
import { notifyCollectionChanged } from "./use-collection-source";
import { forgetAccountEntries } from "./use-collection-view";
import { newItem, withDetail, withPrinting, withQuantity, type CollectionViewItem } from "./collection-item";
import { useWriteOnLeave } from "./use-write-on-leave";
import { reportClientError } from "@/lib/client-error-report";

/**
 * A card's count settles this long after its last click before it's written, so tapping + five times is one write of
 * the final count rather than five.
 */
const WRITE_DEBOUNCE_MS = 500;
/**
 * A card taken out entirely waits this long before it's written, while the toast offers Undo: once written, its
 * printings are gone from the server, and copies put back would come back as plain copies.
 */
export const REMOVE_UNDO_MS = 5000;

/** What the toast says about the edits: saving, saved, a card just taken out (with Undo), or a failure. */
export type EditNotice =
  | { kind: "saving" }
  | { kind: "saved" }
  /** `id`: the card's, or the token printing's. */
  | { kind: "removed"; id: number | string; name: string; undo: () => void }
  | { kind: "error"; message: string }
  /** Something else on the page went through (a link copied). */
  | { kind: "info"; message: string }
  /** The collection being written as a file, then what became of it. */
  | { kind: "exporting" }
  | { kind: "exported"; notice: ExportNotice };

/**
 * Edits to the collection on screen: copies of a card up or down, a card taken out, a new card put in, and which of
 * its printings a card shows.
 *
 * The page changes at once and the write follows, per card, after a short pause. A write that fails puts the card
 * back to the count it had before and says why. An account collection is written through the server; a browser one
 * is rewritten in IndexedDB, by the same rule the server follows (@mtg/core/collection setCardQuantity). Where each card
 * stands between the two is `CollectionEdits` (@mtg/core/collection); this hook keeps its timers and its writes.
 *
 * A card taken out stays on screen at 0 (`items` keeps it) until the page says editing is done, so the grid doesn't
 * shift under the finger; `visible` drops it.
 */
export function useCollectionEditor(initial: CollectionViewItem[], where: "browser" | "account", starting = false) {
  const [items, setItems] = useState(initial);
  const [loadedFrom, setLoadedFrom] = useState(initial);
  const [notice, setNotice] = useState<EditNotice | null>(null);
  // The ref is the truth the handlers and timers read and write at once; the state re-renders the page.
  const [edits, setEdits] = useState<CollectionEdits<CollectionViewItem>>(() => startEdits(starting));
  const latest = useRef(edits);
  const timers = useRef(new Map<CardId, ReturnType<typeof setTimeout>>());
  // Serial writes keep two first cards from overwriting each other's browser rows.
  const writes = useRef(Promise.resolve());

  // The collection reloaded under the page (moved to the account, imported in another tab): show it, unless edits
  // are still on their way, which would be lost. Until then it waits: the render after the last write applies it.
  // Callers pass a stable list (NO_ITEMS), or this would run on every render.
  if (initial !== loadedFrom && editsSettled(edits)) {
    setLoadedFrom(initial);
    setItems(initial);
  }

  function commit(next: CollectionEdits<CollectionViewItem>) {
    latest.current = next;
    setEdits(next);
  }

  const replace = (cardId: CardId, next: CollectionViewItem | null) =>
    setItems((list) => {
      const index = list.findIndex((i) => i.catalogCard.id === cardId);
      if (index < 0) return next ? [...list, next] : list;
      return next ? list.with(index, next) : list.toSpliced(index, 1);
    });

  /** Writes the card's waiting change now. */
  async function write(cardId: CardId) {
    stopTimer(cardId);
    const started = startWrite(latest.current, cardId);
    if (!started) return;
    commit(started.edits);
    if (!started.item) {
      // Nothing to write, so nothing to say: only the toast that offered Undo goes.
      setNotice((current) => (current?.kind === "removed" && current.id === cardId ? null : current));
      return;
    }
    const { catalogCard: card, quantity } = started.item;
    // Once a removal is on its way Undo can't stop it: the toast says it is saving instead.
    if (quantity === 0) setNotice((current) => (current?.kind === "removed" && current.id === card.id ? { kind: "saving" } : current));
    const previousWrite = writes.current;
    let release!: () => void;
    writes.current = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previousWrite;
    let failure: { message: string } | null = null;
    try {
      if (where === "account") {
        const r = await getApis().actions.setCollectionCardQuantity({ cardId: card.id, quantity });
        if (!r.ok) throw new Error(r.error.message);
        forgetAccountEntries();
      } else {
        const stored = await loadCollection();
        if (stored) {
          await updateCollectionRows(stored, setCardQuantity(stored.rows, card.id, quantity));
        } else if (latest.current.start === "none" && quantity > 0) {
          await saveCollection({ catalogEpoch: "", rows: setCardQuantity([], card.id, quantity), unmatched: [], unmatchedCount: 0 });
        } else {
          throw new Error("This browser's collection has expired. Import it again.");
        }
      }
    } catch (err) {
      reportClientError("collection.editQuantity", err, { context: { cardId, quantity } });
      failure = { message: err instanceof Error ? err.message : "couldn't be saved." };
    }
    const { edits: after, rollBack, announce } = finishWrite(latest.current, cardId, failure === null);
    commit(after);
    release();
    if (failure && rollBack) {
      replace(cardId, rollBack.to);
      setNotice({ kind: "error", message: `${displayName(card)}: ${failure.message}` });
    } else if (!failure && editsSettled(after)) {
      setNotice((current) => (current?.kind === "saving" ? { kind: "saved" } : current));
    }
    // Refreshing unmounts the empty-state editor, so it waits for every timer and write to settle.
    if (announce) notifyCollectionChanged();
  }

  function stopTimer(cardId: CardId) {
    clearTimeout(timers.current.get(cardId));
    timers.current.delete(cardId);
  }

  function writeAfter(cardId: CardId, delayMs: number) {
    stopTimer(cardId);
    timers.current.set(
      cardId,
      setTimeout(() => void write(cardId), delayMs),
    );
  }

  /** Undo only the removal. A count entered just before it may still need its own write. */
  function undo(cardId: CardId) {
    const undone = undoRemoval(latest.current, cardId);
    if (!undone) return;
    commit(undone.edits);
    replace(cardId, undone.item);
    if (undone.waits) {
      setNotice({ kind: "saving" });
      writeAfter(cardId, WRITE_DEBOUNCE_MS);
    } else {
      setNotice(null);
      stopTimer(cardId);
    }
  }

  function setQuantity(card: CardSummary, quantity: number) {
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_CARD_COPIES) return;
    const current = items.find((i) => i.catalogCard.id === card.id) ?? null;
    const entered = enterCount(latest.current, card.id, current, quantity, (base) =>
      base ? withQuantity(base, quantity) : newItem(card, quantity),
    );
    if (!entered) return;
    commit(entered.edits);
    // A card at 0 stays on screen, greyed, until editing is done.
    replace(card.id, entered.waiting.item);
    if (entered.waiting.state === "removed") {
      setNotice({ kind: "removed", id: card.id, name: displayName(card), undo: () => undo(card.id) });
      writeAfter(card.id, REMOVE_UNDO_MS);
      return;
    }
    setNotice({ kind: "saving" });
    writeAfter(card.id, WRITE_DEBOUNCE_MS);
    // A card new to the collection has no tags or rules text yet: fetch them so the search finds it.
    if (!current) void fillDetail(card);
  }

  async function fillDetail(card: CardSummary) {
    const r = await getApis().catalog.collectionCards({ cardIds: [card.id], setCodes: [] });
    const detail = r.ok ? r.data.cards[0] : undefined;
    if (!detail) return;
    setItems((list) => list.map((i) => (i.catalogCard.id === card.id ? withDetail(i, detail) : i)));
  }

  /** Shows another printing of a card, and remembers it: on the server for an account, in this browser otherwise. */
  async function choosePrinting(item: CollectionViewItem, choice: PrintingChoice | null) {
    const id = item.catalogCard.id;
    replace(id, withPrinting(item, choice));
    if (where === "browser") {
      setBrowserPrintingChoice(id, choice);
      return;
    }
    const r = await getApis().actions.setCollectionPrintingChoice({ cardId: id, choice });
    if (r.ok) {
      forgetAccountEntries();
      return;
    }
    replace(id, item);
    setNotice({ kind: "error", message: `${displayName(item.catalogCard)}: ${r.error.message}` });
  }

  /** Writes every change still waiting for its pause (or for its Undo) now. */
  function flush() {
    for (const cardId of waitingCards(latest.current)) void write(cardId);
  }
  useWriteOnLeave(flush, () => !editsSettled(latest.current));

  // Stable, so the toast's timer doesn't restart on every render.
  const dismissNotice = useCallback(() => setNotice(null), []);

  const quantityOf = (card: CardSummary) => items.find((i) => i.catalogCard.id === card.id)?.quantity ?? 0;

  return {
    items,
    /** The cards still in the collection: those taken out while editing leave the page when editing is done. */
    visible: items.filter((i) => i.quantity > 0),
    notice,
    dismissNotice,
    /** Says something else on the page failed (the header art), in the same toast. */
    fail: (message: string) => setNotice({ kind: "error", message }),
    /** Says how something else on the page went (a link copied, an export), in the same toast. */
    notify: setNotice,
    /** Writes in flight or waiting for their pause. */
    saving: !editsSettled(edits),
    quantityOf,
    setQuantity,
    choosePrinting,
    /** Done editing: the waiting changes go now; Undo was for while the card was still on screen. */
    flush,
    add: (card: CardSummary) => setQuantity(card, quantityOf(card) + 1),
  };
}

export type CollectionEditor = ReturnType<typeof useCollectionEditor>;
