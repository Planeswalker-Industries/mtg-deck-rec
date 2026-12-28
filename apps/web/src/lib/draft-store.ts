"use client";

import { useSyncExternalStore } from "react";
import type { DeckId, DeckInput } from "@mtg/core/contract";
import {
  DRAFT_SLOTS,
  draftsReducer,
  isUnsaved,
  makeDeckId,
  NO_DRAFTS,
  sameCommanders,
  sameDeck,
  savesInto,
  type DeckDraft,
  type DraftAction,
  type Drafts,
  type DraftSlot,
} from "@mtg/core/journey";
import { MAX_DRAFT_CHARS, readDrafts, readOldDrafts, storableDrafts } from "@mtg/core/stored-drafts";
import { BUILT_DECK_KEY, DRAFTS_KEY, JOURNEY_KEY, SAVED_DECK_KEY, SAVED_MAX_AGE_MS } from "@/lib/deck-storage-keys";

/*
 * The deck in progress (`Drafts`, @mtg/core/journey), in memory and in this browser. Memory is what this tab works with: a
 * change is there for the next line of the same handler, and with storage blocked or full the page goes on without it.
 *
 * Every tab writes the same stored value. A tab takes up what another wrote, except into a slot it is working on itself: two
 * tabs on two decks each keep theirs, and the one changed last is what a reload finds.
 */

/** The most each stored draft may take, tried in turn when the browser has no room: all of it, without its round, its list alone. */
const SIZE_LIMITS = [MAX_DRAFT_CHARS, 200_000, 0];
const OLD_KEYS = [SAVED_DECK_KEY, BUILT_DECK_KEY, JOURNEY_KEY];

let drafts: Drafts = NO_DRAFTS;
/** The slots this tab works on: changed here, or brought to its screen (`holdDraft`). */
const mine: Record<DraftSlot, boolean> = { built: false, pasted: false };
/** The drafts as storage has them, or should: another tab's may be there beside this tab's own. */
let stored: Drafts = NO_DRAFTS;
/** The value `stored` was read from or written as; undefined before the first read. */
let storedJson: string | null | undefined;

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

const readingNow = () => ({ now: Date.now(), maxAgeMs: SAVED_MAX_AGE_MS });

/** Writes `stored`. Returns the size limit it fitted into, or null when the browser took nothing. */
function write(): number | null {
  let storage: Storage;
  try {
    storage = localStorage;
  } catch {
    // Blocked.
    return null;
  }
  for (const limit of SIZE_LIMITS) {
    try {
      const json = storableDrafts(stored, limit);
      if (json === null) storage.removeItem(DRAFTS_KEY);
      else storage.setItem(DRAFTS_KEY, json);
      storedJson = json;
      return limit;
    } catch {
      // No room: what was stored stays, and the next change tries again.
    }
  }
  return null;
}

/** Whether the stored value has a draft that couldn't be read any more, or is past its days. */
function holdsUnread(json: string | null, read: Drafts): boolean {
  try {
    const value = JSON.parse(json ?? "null") as Partial<Record<DraftSlot, unknown>> | null;
    return DRAFT_SLOTS.some((slot) => value?.[slot] && !read[slot]);
  } catch {
    return false;
  }
}

/**
 * The first read of this page load. What the three old keys hold is taken over, a draft already stored giving way only to
 * a newer one: a tab still running the code from before drafts may have written since. The old keys go once the drafts
 * are stored, so a failure in between is tried again on the next load.
 */
function load(json: string | null): void {
  const at = readingNow();
  storedJson = json;
  stored = readDrafts(json, at);
  const [deck, build, round] = OLD_KEYS.map((key) => localStorage.getItem(key)) as [string | null, string | null, string | null];
  if (deck !== null || build !== null || round !== null) {
    const old = readOldDrafts({ deck, build, round }, at, makeDeckId);
    for (const slot of DRAFT_SLOTS) {
      const before = old[slot];
      if (before && before.changedAt > (stored[slot]?.changedAt ?? 0)) {
        stored = draftsReducer(stored, { type: "put", slot, draft: before }, at.now);
      }
    }
    // In memory first: whatever fails from here on, the page has them.
    drafts = stored;
    const limit = write();
    if (limit !== null) {
      OLD_KEYS.forEach((key) => localStorage.removeItem(key));
      // The old values took the room some of it needed.
      if (limit < MAX_DRAFT_CHARS) write();
    }
    return;
  }
  drafts = stored;
  if (holdsUnread(json, stored)) write();
}

const sameContent = (a: DeckDraft | null, b: DeckDraft | null): boolean =>
  storableDrafts({ ...NO_DRAFTS, pasted: a }) === storableDrafts({ ...NO_DRAFTS, pasted: b });

/** The slot's draft as another tab stored it, or none, against the one here. */
function meet(slot: DraftSlot, theirs: DeckDraft | null): void {
  const here = drafts[slot];
  if (here && mine[slot]) {
    if (!theirs || theirs.deckId !== here.deckId || theirs.changedAt <= here.changedAt) return;
    if (!sameDeck(here.deck, theirs.deck)) {
      // Both tabs went on from one deck, each its own way: two decks from here on, so neither is saved over the other.
      if (!here.account) renew(here.deckId);
      return;
    }
    drafts = draftsReducer(drafts, { type: "met", slot, theirs }, Date.now());
    return;
  } else {
    if (sameContent(here, theirs)) return;
    mine[slot] = false;
  }
  drafts = draftsReducer(drafts, { type: "put", slot, draft: theirs }, Date.now());
}

/** Gives the deck another id, in memory: a build and the copy its round is played on are one deck. */
function renew(from: DeckId): DeckId {
  const deckId = makeDeckId();
  for (const slot of DRAFT_SLOTS) {
    if (drafts[slot]?.deckId === from) drafts = draftsReducer(drafts, { type: "renewed", slot, deckId }, Date.now());
  }
  return deckId;
}

/** Brings memory up to date with storage, where another tab may have written. */
function takeUp(): void {
  let json: string | null;
  try {
    json = localStorage.getItem(DRAFTS_KEY);
    if (storedJson === undefined) {
      load(json);
      changed();
      return;
    }
  } catch {
    // Storage is blocked: memory is all there is.
    storedJson ??= null;
    return;
  }
  if (json === storedJson) return;
  storedJson = json;
  stored = readDrafts(json, readingNow());
  const before = drafts;
  for (const slot of DRAFT_SLOTS) meet(slot, stored[slot]);
  if (drafts !== before) changed();
}

/** Stores what this tab did to its drafts since `before`, and tells whoever reads them. */
function keep(before: Drafts): void {
  if (drafts === before) return;
  const touched = DRAFT_SLOTS.filter((slot) => drafts[slot] !== before[slot]);
  for (const slot of touched) {
    mine[slot] = true;
    stored = { ...stored, [slot]: drafts[slot] };
  }
  if (touched.length > 0) write();
  changed();
}

/** The drafts as they stand, for a handler: a change made a line before is in them. */
export function currentDrafts(): Drafts {
  takeUp();
  return drafts;
}

/** Applies an action and returns the drafts after it, stored when a draft changed. A page changes its own deck by `DraftPage`. */
export function changeDrafts(action: DraftAction): Drafts {
  takeUp();
  if (action.type === "asked" || action.type === "put") {
    // Another deck takes the slot, and a page on the one before keeps its own.
    inSlot[action.slot]?.setAside();
    inSlot[action.slot] = null;
  }
  const before = drafts;
  drafts = draftsReducer(before, action, Date.now());
  keep(before);
  return drafts;
}

/** This tab brought the slot's deck to its screen: another tab's deck doesn't take its place from here on. */
export function holdDraft(slot: DraftSlot): void {
  mine[slot] = true;
}

function onStorage(event: StorageEvent): void {
  // No key: the site's storage was cleared.
  if (event.key === DRAFTS_KEY || event.key === null) takeUp();
}

/**
 * One page's deck in a slot. Next keeps a left page alive for Back, so a tab can have two pages on the deck tool, each with
 * a deck of its own. The slot, and with it the browser, has the deck of the page that changed one last; the other page's
 * waits here, with the list it asked for, until that page goes on with it.
 */
export interface DraftPage {
  /** The drafts as this page has them: in its slot its own deck, and none until it has one. */
  now(): Drafts;
  /** The deck alone, for drawing: storage isn't looked at. */
  shown(): DeckDraft | null;
  /** `changeDrafts` for this page. A list it reads becomes its deck, and clearing the slot leaves it without one. */
  change(action: DraftAction): Drafts;
  /** Goes on with the deck that is in the slot, such as the last visit's. */
  take(): void;
  /** Puts this page's deck in the slot, where a save looks for the deck it is of. */
  claim(): void;
  /** Gives up the deck and what was asked for. The browser still keeps the deck. */
  letGo(): void;
}

/** The page whose deck, or ask, each slot has. */
const inSlot: Record<DraftSlot, { setAside: () => void } | null> = { built: null, pasted: null };

export function openDraftPage(slot: DraftSlot): DraftPage {
  let hasDeck = false;
  /** This page's part of the slot while another page has it. */
  let aside: { draft: DeckDraft | null; ask: Drafts["asks"][DraftSlot] } | null = null;
  const page: { setAside: () => void } = {
    setAside() {
      aside = { draft: hasDeck ? drafts[slot] : null, ask: drafts.asks[slot] };
    },
  };

  /** The drafts this page's changes are made on. Before it has a deck, a list it reads is held against the one kept there. */
  function own(): Drafts {
    if (inSlot[slot] === page) return drafts;
    return { ...drafts, [slot]: hasDeck && aside ? aside.draft : drafts[slot], asks: { ...drafts.asks, [slot]: aside?.ask ?? null } };
  }

  /** Puts `next`, made from `own`, in the slot. */
  function put(next: Drafts): Drafts {
    const before = drafts;
    if (inSlot[slot] !== page) {
      inSlot[slot]?.setAside();
      inSlot[slot] = page;
      aside = null;
    }
    drafts = next;
    keep(before);
    return now();
  }

  const shown = () => (hasDeck ? own()[slot] : null);

  function now(): Drafts {
    takeUp();
    return hasDeck ? own() : { ...own(), [slot]: null };
  }

  return {
    now,
    shown,
    change(action) {
      takeUp();
      const mineNow = own();
      const next = draftsReducer(mineNow, action, Date.now());
      if (next === mineNow) return now();
      if (action.type === "read") hasDeck = true;
      if (!next[slot]) hasDeck = false;
      return put(next);
    },
    take() {
      takeUp();
      const next = { ...drafts, asks: own().asks };
      hasDeck = drafts[slot] !== null;
      mine[slot] = true;
      put(next);
    },
    claim() {
      takeUp();
      if (hasDeck) put(own());
    },
    letGo() {
      takeUp();
      const next = draftsReducer(own(), { type: "givenUp", slot }, Date.now());
      hasDeck = false;
      if (inSlot[slot] === page) put(next);
      else aside = null;
      changed();
    },
  };
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  takeUp();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

/** A page's deck, for a component; none on the server. */
export function usePageDraft(page: DraftPage): DeckDraft | null {
  return useSyncExternalStore(subscribe, page.shown, () => null);
}

/**
 * The id a new deck with these cards is saved under from `slot`: its draft's, or null when the draft there is another deck or
 * is in the account as it is. A draft that went on from a deck that was kept becomes a deck of its own here, so the save
 * neither goes over that one nor leaves this one looking unsaved.
 */
export function draftIdFor(slot: DraftSlot, deck: DeckInput): DeckId | null {
  const before = currentDrafts();
  const draft = before[slot];
  if (
    !draft ||
    !sameCommanders(
      draft.commanders.map((card) => card.id),
      deck.commanders,
    )
  )
    return null;
  if (!draft.account && savesInto(draft, deck)) return draft.deckId;
  if (!isUnsaved(draft)) return null;
  const deckId = renew(draft.deckId);
  keep(before);
  return deckId;
}

/**
 * A new deck is on its way to the account as `deckId`. Called with the answer, what this returns marks the draft with that
 * id, if there is one, as the account's; one whose cards changed meanwhile is still unsaved.
 */
export function savingDraft(deckId: DeckId): (answer: { deckId: DeckId; code: string; name: string }) => void {
  const sent = currentDrafts();
  const versions = DRAFT_SLOTS.flatMap((slot) => {
    const draft = sent[slot];
    return draft?.deckId === deckId ? [draft.version] : [];
  });
  return (answer) => void changeDrafts({ type: "saved", saves: deckId, versions, answer, kept: null });
}
