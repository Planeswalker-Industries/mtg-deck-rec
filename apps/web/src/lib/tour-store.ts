import type { TourPreferences } from "@mtg/core/contract";
import { mergeTours, type SyncedTours } from "@mtg/core/tours";
import { getApis } from "@/lib/api/client";
import { TOURS_ENABLED_KEY, TOURS_SEEN_KEY, TOURS_SYNCED_KEY } from "./constants";
import type { TourId } from "./tours";

/**
 * The tours' state: whether they show, and which ones the player has seen. This browser's storage holds both and is what
 * every read here answers from; signed in, the account holds them too (`profiles.tours_seen`, `tours_on`), so they
 * follow the player between devices. `loadTours` reads the account once per page load and `mergeTours` (@mtg/core/tours)
 * decides; until it has answered (`toursKnown`) no tour starts, and one that can't be read starts none.
 *
 * Every read and write of storage is guarded; when it is blocked (private browsing, blocked site data) the state lives
 * in memory for this page load, so a tour still shows at most once and the Tutorials switch still works.
 */

/** Set once a write failed: from then on the in-memory copy is the truth for this page load. */
let memoryEnabled: boolean | undefined;
let memorySeen: TourId[] | undefined;
let memorySynced: SyncedTours | undefined;

/** Where the account's answer stands. `unread` also after a failed read: the next page to ask tries again. */
let account: "unread" | "reading" | "signedOut" | "signedIn" = "unread";
/** Bumped when the account may have changed (a sign-in or sign-out), so an answer to an older question is dropped. */
let generation = 0;
/** The switch as set on this page before the account answered: the player's choice, so it wins over the stored one. */
let switchedEarly: boolean | null = null;

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** Hears changes to the switch, from this tab or another, and the account's answer (`useSyncExternalStore`). */
export function subscribeTours(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === TOURS_ENABLED_KEY || e.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Whether the account has answered, or there is none: until then a tour the player has seen elsewhere could show. */
export const toursKnown = (): boolean => account === "signedOut" || account === "signedIn";

/** Reads the account's tours, once per page load, and merges them with this browser's. Nothing on the page waits for it. */
export function loadTours(): void {
  if (account !== "unread") return;
  account = "reading";
  const asked = generation;
  void getApis()
    .actions.getMyTours()
    .then((result) => {
      if (asked !== generation) return;
      if (!result.ok) {
        account = "unread";
        return;
      }
      merge(result.data);
      changed();
    });
}

function merge(answer: TourPreferences): void {
  const early = switchedEarly;
  switchedEarly = null;
  account = answer.account === null ? "signedOut" : "signedIn";
  if (answer.account === null) return;
  // Tutorials turned on again while the answer was on its way: that emptied the account's list too.
  const { seen, on, send, synced } = mergeTours(
    { seen: readSeen(), synced: readSynced() },
    early === true ? { ...answer, seen: [] } : answer,
  );
  writeSeen(seen);
  writeSynced(synced);
  if (early === null && on !== null && on !== toursEnabled()) writeEnabled(on);
  sendSeen(send);
}

/** Forgets whose tours these are, after a sign-in or sign-out that doesn't load the page again: the next page asks. */
export function forgetToursAccount(): void {
  generation++;
  account = "unread";
  switchedEarly = null;
}

/** Whether tours show; on until the player turns them off. */
export function toursEnabled(): boolean {
  if (memoryEnabled !== undefined) return memoryEnabled;
  try {
    return localStorage.getItem(TOURS_ENABLED_KEY) !== "0";
  } catch {
    return true;
  }
}

/**
 * Turns tours on or off, in this browser and on the account. On also empties the seen list, so every tour shows again, on
 * every device the player is signed in on.
 */
export function setToursEnabled(on: boolean): void {
  if (on) {
    writeSeen([]);
    const synced = readSynced();
    if (synced) writeSynced({ ...synced, ids: [] });
  }
  writeEnabled(on);
  if (!toursKnown()) switchedEarly = on;
  // Sent before the account has answered too: the server refuses a signed-out one harmlessly.
  if (account !== "signedOut") void getApis().actions.setMyToursOn({ on });
  changed();
}

function writeEnabled(on: boolean): void {
  try {
    localStorage.setItem(TOURS_ENABLED_KEY, on ? "1" : "0");
    if (memoryEnabled !== undefined) memoryEnabled = on;
  } catch {
    memoryEnabled = on;
  }
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);

function readSeen(): TourId[] {
  if (memorySeen !== undefined) return memorySeen;
  try {
    return strings(JSON.parse(localStorage.getItem(TOURS_SEEN_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

function writeSeen(seen: TourId[]): void {
  try {
    localStorage.setItem(TOURS_SEEN_KEY, JSON.stringify(seen));
    if (memorySeen !== undefined) memorySeen = seen;
  } catch {
    memorySeen = seen;
  }
}

function readSynced(): SyncedTours | null {
  if (memorySynced !== undefined) return memorySynced;
  try {
    const value = JSON.parse(localStorage.getItem(TOURS_SYNCED_KEY) ?? "null") as { account?: unknown; ids?: unknown } | null;
    return typeof value?.account === "string" ? { account: value.account, ids: strings(value.ids) } : null;
  } catch {
    return null;
  }
}

function writeSynced(synced: SyncedTours | null): void {
  if (synced === null) return;
  try {
    localStorage.setItem(TOURS_SYNCED_KEY, JSON.stringify(synced));
    if (memorySynced !== undefined) memorySynced = synced;
  } catch {
    memorySynced = synced;
  }
}

/** Adds tours to the account's list, and notes them as held there once it says so; a send that fails goes with the next visit's merge. */
function sendSeen(ids: readonly TourId[]): void {
  if (ids.length === 0) return;
  void getApis()
    .actions.addMyToursSeen({ ids: [...ids] })
    .then((result) => {
      const synced = readSynced();
      if (!result.ok || !synced || account !== "signedIn") return;
      // Tutorials turned on again meanwhile took these out of the list.
      const seen = readSeen();
      writeSynced({ ...synced, ids: [...new Set([...synced.ids, ...ids.filter((id) => seen.includes(id))])] });
    });
}

export function tourSeen(id: TourId): boolean {
  return readSeen().includes(id);
}

/** Whether a tour is still to come: tours are on and this one wasn't seen. */
export function tourPending(id: TourId): boolean {
  return toursEnabled() && !tourSeen(id);
}

/** Marks a tour seen, here and on the account: one write per tour, none for one already seen. */
export function markTourSeen(id: TourId): void {
  const seen = readSeen();
  if (seen.includes(id)) return;
  writeSeen([...seen, id]);
  if (account === "signedIn") sendSeen([id]);
}
