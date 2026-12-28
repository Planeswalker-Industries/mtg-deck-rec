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
import { DRAFT_TRIMS, readDrafts, readOldDrafts, storableDrafts, withOldRound, type DraftTrim } from "@mtg/core/stored-drafts";
import { BUILT_DECK_KEY, DRAFTS_KEY, JOURNEY_KEY, SAVED_DECK_KEY, SAVED_MAX_AGE_MS } from "@/lib/deck-storage-keys";

/*
 * The deck in progress (`Drafts`, @mtg/core/journey), in memory and in this browser. Memory is what this tab works with: a
 * change is there for the next line of the same handler, and with storage blocked or full the page goes on without it.
 *
 * Every tab writes the same stored value. A tab takes up what another wrote, except into a slot it is working on itself: two
 * tabs on two decks each keep theirs, and the one changed last is what a reload finds.
 */

const OLD_KEYS = [SAVED_DECK_KEY, BUILT_DECK_KEY, JOURNEY_KEY];

let drafts: Drafts = NO_DRAFTS;
/** The slots this tab works on: changed here, or brought to its screen (`DraftPage.take`). */
const mine: Record<DraftSlot, boolean> = { built: false, pasted: false };
/** The drafts as storage has them, or should: another tab's may be there beside this tab's own. */
let stored: Drafts = NO_DRAFTS;
/** The value `stored` was read from or written as; undefined before the first read. */
let storedJson: string | null | undefined;

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

const readingNow = () => ({ now: Date.now(), maxAgeMs: SAVED_MAX_AGE_MS });

/** Writes `stored`, without as much as the browser has no room for. Returns what was left out, or null when it took nothing. */
function write(): DraftTrim | null {
  let storage: Storage;
  try {
    storage = localStorage;
  } catch {
    // Blocked.
    return null;
  }
  for (const trim of DRAFT_TRIMS) {
    try {
      const json = storableDrafts(stored, trim);
      if (json === null) storage.removeItem(DRAFTS_KEY);
      else storage.setItem(DRAFTS_KEY, json);
      storedJson = json;
      return trim;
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
    stored = withOldRound(stored, round, at);
    // In memory first: whatever fails from here on, the page has them.
    drafts = stored;
    const trim = write();
    if (trim !== null) {
      OLD_KEYS.forEach((key) => localStorage.removeItem(key));
      // The old values took the room some of it needed.
      if (trim !== "nothing") write();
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

/** Gives the deck another id, in memory: a build and its edited list are one deck. */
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

/** What is news about a deck wherever it is; a page changes its own drafts by `DraftPage`. */
type AccountNews = Extract<DraftAction, { type: "saved" | "kept" }>;

/** Applies news from the account and returns the drafts after it, stored when one changed. */
export function changeDrafts(action: AccountNews): Drafts {
  takeUp();
  const before = drafts;
  drafts = draftsReducer(before, action, Date.now());
  keep(before);
  return drafts;
}

function onStorage(event: StorageEvent): void {
  // No key: the site's storage was cleared.
  if (event.key === DRAFTS_KEY || event.key === null) takeUp();
}

/** What happens to one page's drafts. */
type PageAction = Exclude<DraftAction, AccountNews | { type: "met" | "renewed" | "put" }>;

/**
 * One page's drafts. Next keeps a left page alive for Back, so a tab can have two pages on the deck tool, each with decks of
 * its own. A slot, and with it the browser, has the deck of the page that changed one last; the other page's waits here,
 * with the list or build it asked for, until that page goes on with it.
 */
export interface DraftPage {
  /** The drafts as this page has them: in each slot its own deck, and none until it has one. */
  now(): Drafts;
  /** One of them alone, for drawing: storage isn't looked at. */
  shown(slot: DraftSlot): DeckDraft | null;
  /** The slot this page is on, the same way. */
  on(): DraftSlot | null;
  /** A list read here or a deck built here becomes this page's, and clearing a slot leaves the page without one. */
  change(action: PageAction): Drafts;
  /** Goes on with the deck that is in the slot, such as the last visit's. */
  take(slot: DraftSlot): Drafts;
  /** Puts this page's deck in the slot, where a save looks for the deck it is of. */
  claim(slot: DraftSlot): void;
  /** Gives up the decks and what was asked for. The browser still keeps the decks. */
  letGo(): void;
}

/** The page whose deck, or ask, each slot has. */
const inSlot: Record<DraftSlot, { setAside: (slot: DraftSlot) => void } | null> = { built: null, pasted: null };

/** The slots an action changes. */
function slotsOf(action: PageAction): readonly DraftSlot[] {
  switch (action.type) {
    case "cleared":
      return action.slots;
    case "went":
      return [];
    case "read":
    case "built":
      return [action.asked.slot];
    case "improved":
    case "answered":
    case "owned":
      return ["built"];
    default:
      return [action.slot];
  }
}

export function openDraftPage(): DraftPage {
  const hasDeck: Record<DraftSlot, boolean> = { built: false, pasted: false };
  /** This page's part of a slot while another page has it. */
  const aside: Record<DraftSlot, { draft: DeckDraft | null; ask: Drafts["asks"][DraftSlot] } | null> = { built: null, pasted: null };
  let on: DraftSlot | null = null;
  const page = {
    setAside(slot: DraftSlot) {
      aside[slot] = { draft: hasDeck[slot] ? drafts[slot] : null, ask: drafts.asks[slot] };
    },
  };

  /** This page's deck in the slot; before it has one, the one kept there, which a list or build is held against. */
  const draftIn = (slot: DraftSlot) => {
    const kept = aside[slot];
    return inSlot[slot] !== page && hasDeck[slot] && kept ? kept.draft : drafts[slot];
  };
  const askIn = (slot: DraftSlot) => (inSlot[slot] === page ? drafts.asks[slot] : (aside[slot]?.ask ?? null));
  /** The drafts this page's changes are made on. */
  const own = (): Drafts => ({
    ...drafts,
    built: draftIn("built"),
    pasted: draftIn("pasted"),
    asks: { built: askIn("built"), pasted: askIn("pasted") },
    on,
  });

  /** Puts `next`, made from `own`, in those slots. */
  function put(slots: readonly DraftSlot[], next: Drafts): Drafts {
    const before = drafts;
    for (const slot of slots) {
      if (inSlot[slot] !== page) {
        inSlot[slot]?.setAside(slot);
        inSlot[slot] = page;
        aside[slot] = null;
      }
      drafts = { ...drafts, [slot]: next[slot], asks: { ...drafts.asks, [slot]: next.asks[slot] } };
    }
    drafts = { ...drafts, clock: next.clock };
    keep(before);
    return now();
  }

  const shown = (slot: DraftSlot) => (hasDeck[slot] ? draftIn(slot) : null);

  function now(): Drafts {
    takeUp();
    return { ...own(), built: shown("built"), pasted: shown("pasted") };
  }

  return {
    now,
    shown,
    on: () => on,
    change(action) {
      takeUp();
      const mineNow = own();
      const next = draftsReducer(mineNow, action, Date.now());
      if (next === mineNow) return now();
      on = next.on;
      const slots = slotsOf(action);
      for (const slot of slots) {
        if (action.type === "read" || action.type === "built") hasDeck[slot] = true;
        if (!next[slot]) hasDeck[slot] = false;
      }
      return put(slots, next);
    },
    take(slot) {
      takeUp();
      const next = { ...own(), [slot]: drafts[slot] };
      hasDeck[slot] = drafts[slot] !== null;
      mine[slot] = true;
      return put([slot], next);
    },
    claim(slot) {
      takeUp();
      if (hasDeck[slot]) put([slot], own());
    },
    letGo() {
      takeUp();
      on = null;
      for (const slot of DRAFT_SLOTS) {
        const next = draftsReducer(own(), { type: "givenUp", slot }, Date.now());
        hasDeck[slot] = false;
        if (inSlot[slot] === page) {
          put([slot], next);
          // Nobody here works on it any more, so what another tab made since stands in its place.
          mine[slot] = false;
          meet(slot, stored[slot]);
        } else aside[slot] = null;
      }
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

/** A page's deck in a slot, for a component; none on the server. */
export function usePageDraft(page: DraftPage, slot: DraftSlot): DeckDraft | null {
  return useSyncExternalStore(
    subscribe,
    () => page.shown(slot),
    () => null,
  );
}

/** The slot a page is on, for a component. */
export function usePageSlot(page: DraftPage): DraftSlot | null {
  return useSyncExternalStore(subscribe, page.on, () => null);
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
  return (answer) => void changeDrafts({ type: "saved", saves: deckId, versions, answer });
}
