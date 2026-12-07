"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CardSummary, PrintingChoice } from "@mtg/core/contract";
import { setCardQuantity } from "@mtg/core/collection";
import { getApis } from "@/lib/api/client";
import { setBrowserPrintingChoice } from "@/lib/collection-display-prefs";
import { loadCollection, saveCollection, updateCollectionRows } from "@/lib/collection-store";
import { displayName } from "@/lib/cards";
import { notifyCollectionChanged } from "./use-collection-source";
import { forgetAccountEntries } from "./use-collection-view";
import { newItem, withDetail, withPrinting, withQuantity, type CollectionViewItem } from "./collection-item";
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
  | { kind: "removed"; cardId: number; name: string; undo: () => void }
  | { kind: "error"; message: string }
  /** Something else on the page went through (a link copied). */
  | { kind: "info"; message: string };

/**
 * Edits to the collection on screen: copies of a card up or down, a card taken out, a new card put in, and which of
 * its printings a card shows.
 *
 * The page changes at once and the write follows, per card, after a short pause. A write that fails puts the card
 * back to the count it had before and says why. An account collection is written through the server; a browser one
 * is rewritten in IndexedDB, by the same rule the server follows (@mtg/core/collection setCardQuantity).
 *
 * A card taken out stays on screen at 0 (`items` keeps it) until the page says editing is done, so the grid doesn't
 * shift under the finger; `visible` drops it.
 */
export function useCollectionEditor(initial: CollectionViewItem[], where: "browser" | "account", starting = false) {
  const [items, setItems] = useState(initial);
  const [loadedFrom, setLoadedFrom] = useState(initial);
  const [notice, setNotice] = useState<EditNotice | null>(null);
  const [saving, setSaving] = useState(0);
  const [waiting, setWaiting] = useState(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  /** The count each waiting card will be written at, so leaving the page can write it rather than drop it. */
  const waitingWrites = useRef(new Map<number, { card: CardSummary; quantity: number }>());
  /** The item each card was when its first unsaved change was made, to go back to if the write fails. */
  const before = useRef(new Map<number, CollectionViewItem | null>());
  const canCreate = useRef(starting);
  const created = useRef(false);
  const activeWrites = useRef(0);
  // Serial writes keep two first cards from overwriting each other's browser rows.
  const writes = useRef(Promise.resolve());

  // The collection reloaded under the page (moved to the account, imported in another tab): show it, unless edits
  // are still on their way, which would be lost. `waiting` and `saving` mirror the refs, which render can't read.
  // Until then it waits: the render after the last write applies it. Callers pass a stable list (NO_ITEMS), or this
  // would run on every render.
  if (initial !== loadedFrom && waiting === 0 && saving === 0) {
    setLoadedFrom(initial);
    setItems(initial);
  }

  const replace = (cardId: number, next: CollectionViewItem | null) =>
    setItems((list) => {
      const index = list.findIndex((i) => i.catalogCard.id === cardId);
      if (index < 0) return next ? [...list, next] : list;
      return next ? list.with(index, next) : list.toSpliced(index, 1);
    });

  async function write(card: CardSummary, quantity: number) {
    activeWrites.current++;
    setSaving((n) => n + 1);
    // Once a removal is on its way Undo can't stop it: the toast says it is saving instead.
    if (quantity === 0) setNotice((current) => (current?.kind === "removed" && current.cardId === card.id ? { kind: "saving" } : current));
    const previousWrite = writes.current;
    let release!: () => void;
    writes.current = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previousWrite;
    let failed = false;
    try {
      if (where === "account") {
        const r = await getApis().actions.setCollectionCardQuantity({ cardId: card.id, quantity });
        if (!r.ok) throw new Error(r.error.message);
        forgetAccountEntries();
      } else {
        const stored = await loadCollection();
        if (stored) {
          await updateCollectionRows(stored, setCardQuantity(stored.rows, card.id, quantity));
        } else if (canCreate.current && quantity > 0) {
          await saveCollection({ catalogEpoch: "", rows: setCardQuantity([], card.id, quantity), unmatched: [], unmatchedCount: 0 });
        } else {
          throw new Error("This browser's collection has expired. Import it again.");
        }
      }
      canCreate.current = false;
      if (starting) created.current = true;
      before.current.delete(card.id);
    } catch (err) {
      failed = true;
      reportClientError("collection.editQuantity", err, { context: { cardId: card.id, quantity } });
      const previous = before.current.get(card.id);
      before.current.delete(card.id);
      replace(card.id, previous ?? null);
      setNotice({ kind: "error", message: `${displayName(card)}: ${err instanceof Error ? err.message : "couldn't be saved."}` });
    } finally {
      release();
      setSaving((n) => n - 1);
      activeWrites.current--;
      if (!failed && activeWrites.current === 0 && timers.current.size === 0) {
        setNotice((current) => (current?.kind === "saving" ? { kind: "saved" } : current));
      }
      // Refreshing unmounts the empty-state editor; every timer and write must settle first.
      if (created.current && activeWrites.current === 0 && waitingWrites.current.size === 0) {
        created.current = false;
        notifyCollectionChanged();
      }
    }
  }

  function schedule(card: CardSummary, quantity: number, delayMs: number) {
    const timer = timers.current.get(card.id);
    if (timer) clearTimeout(timer);
    timers.current.set(
      card.id,
      setTimeout(() => {
        timers.current.delete(card.id);
        waitingWrites.current.delete(card.id);
        setWaiting(timers.current.size);
        void write(card, quantity);
      }, delayMs),
    );
    waitingWrites.current.set(card.id, { card, quantity });
    setWaiting(timers.current.size);
  }

  /** Puts a card back as it was before its unsaved changes, and drops the write that was waiting. */
  function undo(card: CardSummary) {
    const timer = timers.current.get(card.id);
    if (timer) clearTimeout(timer);
    timers.current.delete(card.id);
    waitingWrites.current.delete(card.id);
    setWaiting(timers.current.size);
    setNotice(null);
    if (!before.current.has(card.id)) return;
    replace(card.id, before.current.get(card.id) ?? null);
    before.current.delete(card.id);
  }

  function setQuantity(card: CardSummary, quantity: number) {
    const next = Math.max(0, quantity);
    const current = items.find((i) => i.catalogCard.id === card.id) ?? null;
    const owned = current && current.quantity > 0 ? current : null;
    if (!before.current.has(card.id)) before.current.set(card.id, owned);
    const updated = current ? withQuantity(current, next) : next > 0 ? newItem(card, next) : null;
    // A card at 0 stays on screen, greyed, until editing is done.
    replace(card.id, updated);
    if (next === 0) {
      setNotice({ kind: "removed", cardId: card.id, name: displayName(card), undo: () => undo(card) });
      schedule(card, next, REMOVE_UNDO_MS);
      return;
    }
    setNotice({ kind: "saving" });
    schedule(card, next, WRITE_DEBOUNCE_MS);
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
    for (const timer of timers.current.values()) clearTimeout(timer);
    timers.current.clear();
    const pending = [...waitingWrites.current.values()];
    waitingWrites.current.clear();
    setWaiting(0);
    for (const { card, quantity } of pending) void write(card, quantity);
  }
  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  });

  // Leaving the page writes whatever was still waiting: on another route the editor unmounts; a reload or a closed tab
  // hides the page first, which is the last moment a write can still start.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushRef.current();
    };
    const onPageHide = () => flushRef.current();
    // A write started this late can still be cut off as the page goes, so a change still waiting asks first.
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (waitingWrites.current.size === 0 && activeWrites.current === 0) return;
      e.preventDefault();
      flushRef.current();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      flushRef.current();
    };
  }, []);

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
    /** Says something else on the page went through, in the same toast. */
    inform: (message: string) => setNotice({ kind: "info", message }),
    /** Writes in flight or waiting for their pause. */
    saving: saving > 0 || waiting > 0,
    quantityOf,
    setQuantity,
    choosePrinting,
    /** Done editing: the waiting changes go now; Undo was for while the card was still on screen. */
    flush,
    add: (card: CardSummary) => setQuantity(card, quantityOf(card) + 1),
  };
}

export type CollectionEditor = ReturnType<typeof useCollectionEditor>;
