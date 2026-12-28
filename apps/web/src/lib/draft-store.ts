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

/** Applies an action and returns the drafts after it, stored when a draft changed. */
export function changeDrafts(action: DraftAction): Drafts {
  takeUp();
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

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  takeUp();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

/** The drafts, for a component; none on the server and until this browser's are read. */
export function useDrafts(): Drafts {
  return useSyncExternalStore(
    subscribe,
    () => drafts,
    () => NO_DRAFTS,
  );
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
