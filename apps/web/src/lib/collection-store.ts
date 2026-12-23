import type { CardId, ResolvedCollectionRow, UnresolvedCollectionRow } from "@mtg/core/contract";
import { isReturnVisit } from "@mtg/core/contract";
import { BROWSER_COLLECTION_DAYS } from "@/lib/constants";
import { countStep } from "@/lib/steps";

/**
 * A collection imported without an account, kept in this browser's IndexedDB for BROWSER_COLLECTION_DAYS (localStorage can't hold tens
 * of thousands of rows). Nothing is sent to the server except card ids when the deck tool asks for owned-only
 * suggestions, and one anonymous count the first time it is used on a later day than its import.
 */
export interface UnmatchedLine {
  rowNo: number;
  name: string | null;
  reason: UnresolvedCollectionRow["reason"];
}

export interface StoredCollection {
  version: 1;
  /** Catalog version the ids were matched against; a newer catalog can re-match them. */
  catalogEpoch: string;
  importedAt: number;
  expiresAt: number;
  rows: ResolvedCollectionRow[];
  /** The first unmatched lines, for showing the user what didn't import. */
  unmatched: UnmatchedLine[];
  unmatchedCount: number;
  /** Its use on a later UTC day than the import has been counted (`collection_returned`). Each import clears it. */
  returnCounted?: boolean;
}

const DB_NAME = "mtg-deck-rec";
const STORE = "collection";
const KEY = "current";
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const TTL_MS = BROWSER_COLLECTION_DAYS * MS_PER_DAY;
export const MAX_UNMATCHED_KEPT = 500;
// Client code reads it from here; a server page takes it from constants, as this file reaches the API client.
export { BROWSER_COLLECTION_DAYS };

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function inStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

const isStoredCollection = (value: unknown): value is StoredCollection => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v.version === 1 &&
    typeof v.catalogEpoch === "string" &&
    typeof v.importedAt === "number" &&
    typeof v.expiresAt === "number" &&
    Array.isArray(v.rows) &&
    Array.isArray(v.unmatched) &&
    typeof v.unmatchedCount === "number"
  );
};

const isUncountedReturn = (collection: StoredCollection) => !collection.returnCounted && isReturnVisit(collection.importedAt, Date.now());

/**
 * Flags the record and counts the return, once. One transaction reads and writes it, so two loads at once count once
 * and an edit saved meanwhile isn't undone; a browser that won't store the flag counts nothing.
 */
async function countReturn(): Promise<void> {
  let flagged = false;
  await inStore("readwrite", (store) => {
    const request = store.get(KEY);
    request.onsuccess = () => {
      const value: unknown = request.result;
      if (!isStoredCollection(value) || !isUncountedReturn(value)) return;
      store.put({ ...value, returnCounted: true } satisfies StoredCollection, KEY);
      flagged = true;
    };
    return request;
  });
  if (flagged) countStep("collection_returned");
}

/** The saved collection, or null when there's none, it expired, or this browser won't open IndexedDB. */
export async function loadCollection(): Promise<StoredCollection | null> {
  try {
    const value = await inStore<unknown>("readonly", (store) => store.get(KEY));
    if (!isStoredCollection(value)) return null;
    if (value.expiresAt <= Date.now()) {
      await clearCollection();
      return null;
    }
    if (isUncountedReturn(value)) {
      // A failed count never hides the collection. The flag is set on what is returned, so an edit of it keeps it.
      await countReturn().catch(() => undefined);
      return { ...value, returnCounted: true };
    }
    return value;
  } catch {
    return null;
  }
}

/** Saves an import, renewing its expiry. Merge retains printing rows; consumers fold their per-card quantities. */
export async function saveCollection(
  collection: Pick<StoredCollection, "catalogEpoch" | "rows" | "unmatched" | "unmatchedCount">,
  mode: "replace" | "merge" = "replace",
): Promise<StoredCollection> {
  const previous = mode === "merge" ? await loadCollection() : null;
  const now = Date.now();
  const stored: StoredCollection = {
    version: 1,
    importedAt: now,
    expiresAt: now + TTL_MS,
    ...collection,
    rows: [...(previous?.rows ?? []), ...collection.rows],
    unmatched: [...(previous?.unmatched ?? []), ...collection.unmatched].slice(0, MAX_UNMATCHED_KEPT),
    unmatchedCount: (previous?.unmatchedCount ?? 0) + collection.unmatchedCount,
  };
  await inStore("readwrite", (store) => store.put(stored, KEY));
  return stored;
}

/**
 * Writes hand edits to the saved collection's rows, keeping when it was imported and when it expires: editing isn't
 * a new import. Throws when the browser won't store it.
 */
export async function updateCollectionRows(collection: StoredCollection, rows: ResolvedCollectionRow[]): Promise<StoredCollection> {
  const stored: StoredCollection = { ...collection, rows };
  await inStore("readwrite", (store) => store.put(stored, KEY));
  return stored;
}

export async function clearCollection(): Promise<void> {
  try {
    await inStore("readwrite", (store) => store.delete(KEY));
  } catch {
    // Nothing stored, or the browser blocks IndexedDB.
  }
}

export function collectionTotals(collection: StoredCollection): { uniqueCards: number; totalQuantity: number } {
  return {
    uniqueCards: new Set(collection.rows.map((r) => r.cardId)).size,
    totalQuantity: collection.rows.reduce((sum, r) => sum + r.quantity, 0),
  };
}

/** Distinct cards owned, whatever the printing, for owned-only recommendations. */
export function ownedCardIds(collection: StoredCollection): CardId[] {
  return [...new Set(collection.rows.map((r) => r.cardId))];
}
