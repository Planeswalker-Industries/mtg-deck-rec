"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  CardId,
  CardSet,
  CollectionArt,
  CollectionCardDetail,
  CollectionEntry,
  CollectionPrintingCopies,
  CollectionPrintingDetail,
  CollectionTokenEntry,
  CollectionTotals,
  PrintingId,
} from "@mtg/core/contract";
import { MAX_COLLECTION_CARD_IDS, MAX_COLLECTION_PRINTING_IDS } from "@mtg/core/schemas";
import { ownedPrintings, shownPrinting, tokenEntries, type CardPrinting } from "@mtg/core/collection";
import { getApis } from "@/lib/api/client";
import { browserCollectionArt, browserPrintingChoices } from "@/lib/collection-display-prefs";
import type { StoredCollection } from "@/lib/collection-store";
import { useCollectionSource, type CollectionSource } from "./use-collection-source";
import { viewItem, type CollectionViewItem } from "./collection-item";
import { reportClientError } from "@/lib/client-error-report";

export type { CollectionViewItem } from "./collection-item";

/** How many card chunks load at once: a large collection shouldn't spend its rate-limit budget in one burst. */
const CONCURRENT_CHUNKS = 3;
/** How long loaded cards and entries are reused: returning to the page stays instant, prices are at most this stale. */
const VIEW_CACHE_TTL_MS = 30 * 60 * 1000;

/**
 * Cards, printings, sets and the account's entries already loaded in this tab. Card and printing details are catalog
 * data, the same for every visitor; the entries are reused only while the account's totals (count, copies, last
 * change) stay the same.
 */
const cardCache = new Map<number, { detail: CollectionCardDetail; at: number }>();
/** null records a printing the catalog doesn't know, so it isn't asked for again. */
const printingCache = new Map<string, { detail: CollectionPrintingDetail | null; at: number }>();
/** null records a set the catalog doesn't know, so it isn't asked for again. */
const setCache = new Map<string, { set: CardSet | null; at: number }>();
let accountEntriesCache: { key: string; entries: CollectionEntry[]; at: number } | null = null;

const isFresh = (at: number) => Date.now() - at < VIEW_CACHE_TTL_MS;
const totalsKey = (t: CollectionTotals) => `${t.uniqueCards}:${t.totalQuantity}:${t.updatedAt}`;

/** Forgets the account's entries, so the next view reads them again: a printing choice changes them, not the totals. */
export function forgetAccountEntries() {
  accountEntriesCache = null;
}

function cachedAccountEntries(totals: CollectionTotals): CollectionEntry[] | null {
  const cached = accountEntriesCache;
  return cached && cached.key === totalsKey(totals) && isFresh(cached.at) ? cached.entries : null;
}

export type CollectionViewState =
  | { status: "loading"; loaded: number; total: number }
  | { status: "none"; signedIn: boolean }
  | { status: "error"; message: string }
  | {
      status: "ready";
      where: "browser" | "account";
      items: CollectionViewItem[];
      sets: CardSet[];
      art: CollectionArt | null;
      tokens: CollectionTokenEntry[];
      /** Why an account's tokens could not be read; the cards still show. */
      tokensProblem: string | null;
    };

/** One list for every render without tokens, since the editor starts afresh when its list changes. */
const NO_TOKENS: CollectionTokenEntry[] = [];

/** A browser collection's rows folded to one entry per card, like the account's `my_collection_entries`. */
function browserEntries(collection: StoredCollection): CollectionEntry[] {
  const choices = browserPrintingChoices();
  const byCard = new Map<number, { quantity: number; setCodes: Set<string>; printings: Map<string, CollectionPrintingCopies> }>();
  for (const row of collection.rows) {
    const entry = byCard.get(row.cardId) ?? { quantity: 0, setCodes: new Set<string>(), printings: new Map() };
    entry.quantity += row.quantity;
    if (row.setCode) entry.setCodes.add(row.setCode);
    const key = `${row.printingId ?? ""}:${row.finish}`;
    const copies = entry.printings.get(key) ?? { printingId: row.printingId, finish: row.finish, quantity: 0 };
    entry.printings.set(key, { ...copies, quantity: copies.quantity + row.quantity });
    byCard.set(row.cardId, entry);
  }
  return [...byCard].map(([cardId, e]) => ({
    cardId: cardId as CardId,
    quantity: e.quantity,
    setCodes: [...e.setCodes],
    printings: [...e.printings.values()].toSorted((a, b) => b.quantity - a.quantity),
    preferred: choices.get(cardId) ?? null,
  }));
}

/** Runs `run` over `items` with at most `limit` in flight, keeping results in order. */
async function inBatches<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

type FilledView = { status: "ready"; items: CollectionViewItem[]; sets: CardSet[] };

const printingIdsOf = (entries: CollectionEntry[]) => [
  ...new Set(entries.flatMap((e) => (e.printings ?? []).flatMap((p) => (p.printingId === null ? [] : [p.printingId as string])))),
];

/** The view built from cached cards alone, or null when any card, printing or set still has to load. */
function fromCache(entries: CollectionEntry[]): FilledView | null {
  const printings = new Map<string, CollectionPrintingDetail>();
  for (const id of printingIdsOf(entries)) {
    const cached = printingCache.get(id);
    if (!cached || !isFresh(cached.at)) return null;
    if (cached.detail) printings.set(id, cached.detail);
  }
  const items: CollectionViewItem[] = [];
  for (const e of entries) {
    const cached = cardCache.get(e.cardId);
    if (!cached || !isFresh(cached.at)) return null;
    items.push(viewItem(cached.detail, e, printings));
  }
  const sets: CardSet[] = [];
  for (const code of new Set(entries.flatMap((e) => e.setCodes))) {
    const cached = setCache.get(code);
    if (!cached || !isFresh(cached.at)) return null;
    if (cached.set) sets.push(cached.set);
  }
  return { status: "ready", items, sets };
}

/**
 * Card and printing details for every entry, in chunks the route accepts, asking only for what this tab hasn't
 * loaded yet. `onProgress` hears how many cards have loaded so far.
 */
async function fillEntries(
  entries: CollectionEntry[],
  onProgress: (loaded: number, total: number) => void,
): Promise<{ status: "error"; message: string } | FilledView> {
  const missingCards = [...new Set(entries.map((e) => e.cardId))].filter((id) => {
    const cached = cardCache.get(id);
    return !cached || !isFresh(cached.at);
  });
  const missingPrintings = printingIdsOf(entries).filter((id) => {
    const cached = printingCache.get(id);
    return !cached || !isFresh(cached.at);
  });
  const missingSets = [...new Set(entries.flatMap((e) => e.setCodes))].filter((code) => {
    const cached = setCache.get(code);
    return !cached || !isFresh(cached.at);
  });
  // Each request carries a chunk of cards and a chunk of printings; set names ride along with the first.
  const chunkCount = Math.max(
    Math.ceil(missingCards.length / MAX_COLLECTION_CARD_IDS),
    Math.ceil(missingPrintings.length / MAX_COLLECTION_PRINTING_IDS),
    missingSets.length > 0 ? 1 : 0,
  );
  const chunks = Array.from({ length: chunkCount }, (_, i) => ({
    cardIds: missingCards.slice(i * MAX_COLLECTION_CARD_IDS, (i + 1) * MAX_COLLECTION_CARD_IDS),
    printingIds: missingPrintings.slice(i * MAX_COLLECTION_PRINTING_IDS, (i + 1) * MAX_COLLECTION_PRINTING_IDS) as PrintingId[],
    setCodes: i === 0 ? missingSets : [],
  }));
  let loaded = entries.length - missingCards.length;
  onProgress(loaded, entries.length);

  const results = await inBatches(chunks, CONCURRENT_CHUNKS, async (chunk) => {
    const result = await getApis().catalog.collectionCards(chunk);
    if (result.ok) {
      const at = Date.now();
      for (const detail of result.data.cards) cardCache.set(detail.card.id, { detail, at });
      const knownSets = new Map(result.data.sets.map((s) => [s.code, s]));
      for (const code of chunk.setCodes) setCache.set(code, { set: knownSets.get(code) ?? null, at });
      const knownPrintings = new Map(result.data.printings.map((p) => [p.id as string, p]));
      for (const id of chunk.printingIds) printingCache.set(id, { detail: knownPrintings.get(id) ?? null, at });
    }
    loaded += chunk.cardIds.length;
    onProgress(loaded, entries.length);
    return result;
  });
  const failed = results.find((r) => !r.ok);
  if (failed && !failed.ok) return { status: "error", message: failed.error.message };

  // Cards the catalog didn't return stay out of the view, as before; everything else is now cached.
  const returned = new Set(results.flatMap((r) => (r.ok ? r.data.cards.map((d) => d.card.id as number) : [])));
  const asked = new Set<number>(missingCards);
  const present = entries.filter((e) => returned.has(e.cardId) || !asked.has(e.cardId));
  return fromCache(present) ?? { status: "error", message: "Couldn't load your collection. Try again in a moment." };
}

/**
 * The visitor's collection with every card filled in, wherever it lives. The entries come from the browser or the
 * account; the cards, their tags and rules text, the printings and the set names come from the catalog, in chunks the
 * route accepts. `art` is the header art the player chose, or null for the default.
 */
export function useCollectionView(): CollectionViewState {
  const { source, refreshing } = useCollectionSource();
  const [state, setState] = useState<CollectionViewState>({ status: "loading", loaded: 0, total: 0 });
  const [art, setArt] = useState<CollectionArt | null>(null);
  const [accountTokens, setAccountTokens] = useState<{
    source: CollectionSource;
    entries: CollectionTokenEntry[];
    problem: string | null;
  } | null>(null);

  // An account's tokens are read each time the collection is, never cached under its totals: an import that changes only
  // tokens leaves those as they were. Kept with the source they came with, so a replaced or cleared collection's never show.
  useEffect(() => {
    if (source.kind !== "account" || refreshing) return;
    let active = true;
    void getApis()
      .actions.getMyCollectionTokens()
      .then((result) => {
        if (!active) return;
        setAccountTokens(
          result.ok ? { source, entries: result.data, problem: null } : { source, entries: NO_TOKENS, problem: result.error.message },
        );
      });
    return () => {
      active = false;
    };
  }, [source, refreshing]);

  const { tokens, tokensProblem } = useMemo(() => {
    if (source.kind === "browser") {
      const { tokens: rows = [], tokenPrintings = [] } = source.collection;
      return { tokens: tokenEntries(rows, tokenPrintings), tokensProblem: null };
    }
    const read = accountTokens?.source === source ? accountTokens : null;
    return { tokens: read?.entries ?? NO_TOKENS, tokensProblem: read?.problem ?? null };
  }, [source, accountTokens]);

  // The header art lives apart from the entries: the account's on the server, a browser collection's in the browser.
  useEffect(() => {
    if (source.kind === "browser") {
      // localStorage is readable only after hydration, so it is read here rather than during render.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setArt(browserCollectionArt());
      return;
    }
    if (source.kind !== "account") return;
    let active = true;
    void getApis()
      .actions.getMyCollectionArt()
      .then((result) => {
        // The default art shows when the choice can't be read; nothing else depends on it.
        if (active && result.ok) setArt(result.data);
      });
    return () => {
      active = false;
    };
  }, [source.kind]);

  // A collection this tab has already loaded, unchanged since, shows at once without asking the server again.
  const cached = useMemo((): FilledView | null => {
    if (source.kind !== "browser" && source.kind !== "account") return null;
    const entries = source.kind === "browser" ? browserEntries(source.collection) : cachedAccountEntries(source.totals);
    if (!entries || entries.length === 0) return null;
    return fromCache(entries);
  }, [source]);

  useEffect(() => {
    if (source.kind === "loading" || source.kind === "none" || cached) return;
    const from: Extract<CollectionSource, { kind: "browser" | "account" }> = source;
    let active = true;

    async function load(): Promise<CollectionViewState> {
      let entries: CollectionEntry[];
      if (from.kind === "browser") entries = browserEntries(from.collection);
      else {
        const result = await getApis().actions.getMyCollectionEntries();
        if (!result.ok) return { status: "error", message: result.error.message };
        entries = result.data;
        accountEntriesCache = { key: totalsKey(from.totals), entries, at: Date.now() };
      }
      if (entries.length === 0) return { status: "none", signedIn: from.kind === "account" || from.signedIn };
      const filled = await fillEntries(entries, (loaded, total) => {
        if (active) setState({ status: "loading", loaded, total });
      });
      return filled.status === "ready" ? { ...filled, where: from.kind, art: null, tokens: NO_TOKENS, tokensProblem: null } : filled;
    }

    void load()
      .catch((err: unknown): CollectionViewState => {
        reportClientError("collection.view", err);
        return { status: "error", message: "Couldn't load your collection. Try again in a moment." };
      })
      .then((next) => {
        if (active) setState(next);
      });
    return () => {
      active = false;
    };
  }, [source, cached]);

  // Nothing to load: derived here rather than set from the effect.
  if (source.kind === "none") return { status: "none", signedIn: source.signedIn };
  if (cached && (source.kind === "browser" || source.kind === "account"))
    return { ...cached, where: source.kind, art, tokens, tokensProblem };
  return state.status === "ready" ? { ...state, art, tokens, tokensProblem } : state;
}

export type SharedCollectionViewState =
  | { status: "loading"; loaded: number; total: number }
  | { status: "error"; message: string }
  | {
      status: "ready";
      displayName: string | null;
      items: CollectionViewItem[];
      sets: CardSet[];
      art: CollectionArt | null;
      tokens: CollectionTokenEntry[];
    };

/** Someone's shared collection, by the code in its link, with every card filled in. */
export function useSharedCollectionView(code: string): SharedCollectionViewState {
  const [state, setState] = useState<SharedCollectionViewState>({ status: "loading", loaded: 0, total: 0 });

  useEffect(() => {
    let active = true;

    async function load(): Promise<SharedCollectionViewState> {
      const result = await getApis().actions.getSharedCollection({ code });
      if (!result.ok) return { status: "error", message: result.error.message };
      const filled = await fillEntries(result.data.entries, (loaded, total) => {
        if (active) setState({ status: "loading", loaded, total });
      });
      const { displayName, art, tokens } = result.data;
      return filled.status === "ready" ? { ...filled, displayName, art: art ?? null, tokens } : filled;
    }

    void load()
      .catch((err: unknown): SharedCollectionViewState => {
        reportClientError("collection.sharedView", err);
        return { status: "error", message: "Couldn't load this collection. Try again in a moment." };
      })
      .then((next) => {
        if (active) setState(next);
      });
    return () => {
      active = false;
    };
  }, [code]);

  return state;
}

/** No extra printings to look up. */
const NO_PRINTING_IDS: readonly PrintingId[] = [];

/** Whether this tab already knows a printing (or knows the catalog doesn't). */
const printingKnown = (id: string) => {
  const cached = printingCache.get(id);
  return cached !== undefined && isFresh(cached.at);
};

/** Loads the printings' details into the tab's cache, in chunks the route accepts. A failed chunk is left unknown. */
async function loadPrintings(ids: readonly string[]): Promise<void> {
  const chunks = Array.from({ length: Math.ceil(ids.length / MAX_COLLECTION_PRINTING_IDS) }, (_, i) =>
    ids.slice(i * MAX_COLLECTION_PRINTING_IDS, (i + 1) * MAX_COLLECTION_PRINTING_IDS),
  );
  await inBatches(chunks, CONCURRENT_CHUNKS, async (chunk) => {
    const result = await getApis().catalog.collectionCards({ cardIds: [], setCodes: [], printingIds: chunk as PrintingId[] });
    if (!result.ok) return;
    const at = Date.now();
    const known = new Map(result.data.printings.map((p) => [p.id as string, p]));
    for (const id of chunk) printingCache.set(id, { detail: known.get(id) ?? null, at });
  });
}

export interface CollectionPrintings {
  /** The printing the collection page shows for each card the collection holds, where that is a known printing. */
  shown: ReadonlyMap<CardId, CardPrinting>;
  /** Who painted a printing asked for in `also` (or owned), once loaded; null when unknown. */
  artistOf: (printingId: PrintingId) => string | null;
}

/**
 * The printing the player's collection shows for each card it holds (v51), picked as the collection page picks it
 * (`shownPrinting`: the zoom choice while owned, else the most valuable printing owned), for the deck tool and a build
 * to show the player's own art. Only the printings' details load, never the cards', and they share the collection
 * page's cache. `also` names printings whose artist the caller needs as well (a decklist's own printings). Empty
 * until every printing it needs is known, so a card never shows one printing and then another.
 */
export function useCollectionPrintings(source: CollectionSource, also: readonly PrintingId[] = NO_PRINTING_IDS): CollectionPrintings {
  const [fetched, setFetched] = useState<{ key: string; entries: CollectionEntry[] } | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);

  // A browser collection's entries are at hand; an account's come from this tab's cache or the server.
  const ready = useMemo((): CollectionEntry[] | null => {
    if (source.kind === "browser") return browserEntries(source.collection);
    if (source.kind === "account") return cachedAccountEntries(source.totals);
    return null;
  }, [source]);
  const accountKey = source.kind === "account" ? totalsKey(source.totals) : null;
  const entries = ready ?? (fetched !== null && fetched.key === accountKey ? fetched.entries : null);

  useEffect(() => {
    if (ready || source.kind !== "account") return;
    const key = totalsKey(source.totals);
    let active = true;
    void getApis()
      .actions.getMyCollectionEntries()
      .then((result) => {
        // Default art shows when the entries can't be read; nothing else depends on them.
        if (!active || !result.ok) return;
        accountEntriesCache = { key, entries: result.data, at: Date.now() };
        setFetched({ key, entries: result.data });
      });
    return () => {
      active = false;
    };
  }, [ready, source]);

  const alsoKey = also.join(" ");
  const needed = useMemo(() => [...new Set([...printingIdsOf(entries ?? []), ...(alsoKey ? alsoKey.split(" ") : [])])], [entries, alsoKey]);
  useEffect(() => {
    const missing = needed.filter((id) => !printingKnown(id));
    if (missing.length === 0) return;
    let active = true;
    void loadPrintings(missing)
      .catch((err: unknown) => reportClientError("collection.printings", err, { context: { printings: missing.length } }))
      .then(() => {
        if (active) setLoadedAt(Date.now());
      });
    return () => {
      active = false;
    };
  }, [needed]);

  return useMemo((): CollectionPrintings => {
    const details = new Map<string, CollectionPrintingDetail>();
    let complete = true;
    for (const id of needed) {
      const cached = printingCache.get(id);
      if (!cached) complete = false;
      else if (cached.detail) details.set(id, cached.detail);
    }
    const artistOf = (id: PrintingId) => details.get(id)?.artist ?? null;
    const shown = new Map<CardId, CardPrinting>();
    if (!complete || !entries) return { shown, artistOf };
    for (const e of entries) {
      // Copies matched by name alone count at the card's price when this tab has it, as on the collection page.
      const cardPrice = cardCache.get(e.cardId)?.detail.card.price?.usd ?? null;
      const pick = shownPrinting(ownedPrintings(e.printings ?? [], details, cardPrice), e.preferred);
      if (pick?.printingId) shown.set(e.cardId, { printingId: pick.printingId, artist: pick.artist });
    }
    return { shown, artistOf };
    // loadedAt re-reads the cache once a load lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needed, entries, loadedAt]);
}
