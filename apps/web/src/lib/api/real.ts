import type { ActionsApi, CardId, CardSearchPage, CardSummary, CatalogApi, RecsApi, Result } from "@mtg/core/contract";
import { callAction, offline } from "./call-action";
import { startWarmUp } from "./warm-up";
import { pickedFromDiscover } from "@/lib/discover-pick";
import { savingDraft } from "@/lib/draft-store";
import { noteDeckSaved } from "@/lib/home-returning";
import { countStep } from "@/lib/steps";
import { RECS_ATTEMPT_HEADER, RECS_ATTEMPTS, RECS_RETRY_DELAYS_MS } from "@/lib/constants";
import {
  deleteCollectionAction,
  getMyCollectionArtAction,
  getMyCollectionEntriesAction,
  getMyCollectionSharingAction,
  getMyCollectionTokensAction,
  removeCollectionTokenAction,
  getSharedCollectionAction,
  saveCollectionBatchAction,
  setCollectionArtAction,
  setCollectionCardQuantityAction,
  setCollectionPrintingChoiceAction,
  setCollectionSharingAction,
} from "@/app/collection/actions";
import {
  addMyToursSeenAction,
  getMyAffiliatePreferredAction,
  getMyToursAction,
  setMyAffiliatePreferredAction,
  setMyToursOnAction,
} from "@/app/account/actions";
import { reportClientErrorAction } from "@/app/errors/actions";
import { submitFeedbackAction } from "@/app/feedback/actions";
import { dealRaterCardsAction } from "@/app/rate/actions";
import {
  analyzeDeckAction,
  recordJourneyStartAction,
  getCommanderCoverageAction,
  getCommanderRequestAction,
  importDeckFromUrlAction,
  parseDeckAction,
  requestCommanderDecksAction,
  resolveCollectionRowsAction,
} from "@/app/deck/actions";
import {
  copyDeckAction,
  deleteDeckAction,
  duplicateDeckAction,
  openSavedDeckAction,
  renameDeckAction,
  saveDeckAction,
  setDeckBuiltAction,
  setDeckVisibilityAction,
} from "@/app/decks/actions";

async function postOnce<T>(
  path: string,
  body: string,
  { attempt, keepalive = false }: { attempt?: number; keepalive?: boolean } = {},
): Promise<Result<T>> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(attempt === undefined ? {} : { [RECS_ATTEMPT_HEADER]: String(attempt) }),
      },
      body,
      keepalive,
    });
    return (await res.json()) as Result<T>;
  } catch {
    return { ok: false, error: offline };
  }
}

/** A lookup the CDN may answer. An abort lands in the catch too: the caller asked for it and discards the answer. */
async function get<T>(path: string, signal: AbortSignal | undefined): Promise<Result<T>> {
  try {
    const res = await fetch(path, signal ? { signal } : {});
    return (await res.json()) as Result<T>;
  } catch {
    return { ok: false, error: offline };
  }
}

/** Browsers fail a keepalive request that takes the bodies in flight past 64 KiB; the analytics beacons share that. */
const KEEPALIVE_BUDGET_BYTES = 48 * 1024;
let keepaliveBytesInFlight = 0;

/**
 * A write the player doesn't wait for. A route, not a Server Action, so Save never queues behind it (T068). Kept alive
 * past a navigation while the budget has room; a big batch or a burst past it goes as an ordinary request.
 */
async function postWrite<T>(path: string, input: unknown): Promise<Result<T>> {
  const body = JSON.stringify(input);
  const bytes = new TextEncoder().encode(body).length;
  const keepalive = keepaliveBytesInFlight + bytes <= KEEPALIVE_BUDGET_BYTES;
  if (keepalive) keepaliveBytesInFlight += bytes;
  // Never rejects, so the bytes are always given back.
  const result = await postOnce<T>(path, body, { keepalive });
  if (keepalive) keepaliveBytesInFlight -= bytes;
  return result;
}

const unavailable = <T>(result: Result<T>) => !result.ok && result.error.code === "UPSTREAM_UNAVAILABLE";
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A recommendation request, tried up to `RECS_ATTEMPTS` times while the answer is UPSTREAM_UNAVAILABLE (a cold
 * database's timeout, a dropped connection). The shuffling deck runs its warming-up lines during the retries (`warm-up.ts`),
 * and the route opens an error ticket only for the last try, so the visitor sees an error only when every try failed.
 */
async function post<T>(path: string, input: unknown): Promise<Result<T>> {
  const body = JSON.stringify(input);
  let result = await postOnce<T>(path, body, { attempt: 1 });
  if (!unavailable(result)) return result;
  const done = startWarmUp();
  try {
    for (const [i, delay] of RECS_RETRY_DELAYS_MS.slice(0, RECS_ATTEMPTS - 1).entries()) {
      await pause(delay);
      // Try 1 already ran: this is try i + 2.
      result = await postOnce<T>(path, body, { attempt: i + 2 });
      if (!unavailable(result)) break;
    }
  } finally {
    done();
  }
  return result;
}

/**
 * The longest a request for pairs may take, its tries and their pauses counted: past it the request has failed, so
 * Explore swaps and Upgrades offer a way on instead of waiting.
 */
const SWAP_PAIRS_WAIT_MS = 30_000;

/** A request given up on after `ms`; its late answer is ignored. */
function within<T>(ms: number, request: Promise<Result<T>>): Promise<Result<T>> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: offline }), ms);
    void request.then((result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

const notYet = async (): Promise<Result<never>> => ({
  ok: false,
  error: { code: "INTERNAL", message: "This isn't available yet." },
});

/** Recommendations run as Route Handlers so add, cut and swap requests can load in parallel. */
export const realRecs: RecsApi = {
  swap: (input) => post("/api/recs/swap", input),
  swaps: (input) => within(SWAP_PAIRS_WAIT_MS, post("/api/recs/swaps", input)),
  add: (input) => post("/api/recs/add", input),
  fix: (input) => post("/api/recs/fix", input),
  cut: (input) => post("/api/recs/cut", input),
  build: (input) => post("/api/recs/build", input),
  upgrades: (input) => post("/api/recs/upgrades", input),
  discover: (input) => post("/api/recs/discover", input),
};

export const realActions: ActionsApi = {
  parseDeck: (input) => callAction(() => parseDeckAction(input)),
  analyzeDeck: (input) => callAction(() => analyzeDeckAction(input)),
  // A route, not an action: each pick asks again, and Save must not wait behind it (T068).
  getDeckCoverage: (input) => postOnce("/api/deck-coverage", JSON.stringify(input)),
  importDeckFromUrl: (input) => callAction(() => importDeckFromUrlAction(input)),
  getCommanderCoverage: (input) => callAction(() => getCommanderCoverageAction(input)),
  requestCommanderDecks: (input) => callAction(() => requestCommanderDecksAction(input)),
  getCommanderRequest: (input) => callAction(() => getCommanderRequestAction(input)),
  resolveCollectionRows: (input) => callAction(() => resolveCollectionRowsAction(input)),
  saveCollectionBatch: (input) => callAction(() => saveCollectionBatchAction(input)),
  deleteCollection: () => callAction(() => deleteCollectionAction()),
  getMyCollectionEntries: () => callAction(() => getMyCollectionEntriesAction()),
  getMyCollectionTokens: () => callAction(() => getMyCollectionTokensAction()),
  removeCollectionToken: (input) => callAction(() => removeCollectionTokenAction(input)),
  setCollectionCardQuantity: (input) => callAction(() => setCollectionCardQuantityAction(input)),
  getMyCollectionSharing: () => callAction(() => getMyCollectionSharingAction()),
  setCollectionSharing: (input) => callAction(() => setCollectionSharingAction(input)),
  getSharedCollection: (input) => callAction(() => getSharedCollectionAction(input)),
  setCollectionPrintingChoice: (input) => callAction(() => setCollectionPrintingChoiceAction(input)),
  getMyCollectionArt: () => callAction(() => getMyCollectionArtAction()),
  setCollectionArt: (input) => callAction(() => setCollectionArtAction(input)),
  saveDeck: async (input) => {
    const landed = input.isNew && input.deckId ? savingDraft(input.deckId) : null;
    const result = await callAction(() => saveDeckAction(input));
    // Here, so that every screen's save counts once it is stored; a save over an open deck is an edit, not a new deck. A
    // new deck sent twice counts once: `countStep` counts a step once per browser session.
    if (result.ok && input.isNew) {
      countStep("deck_saved", { fromDiscovery: pickedFromDiscover(input.deck.commanders) });
      // Here for the same reason: a deck just saved is no longer one this browser alone holds (Home, the built page).
      landed?.({ ...result.data, name: input.name });
      noteDeckSaved();
    }
    return result;
  },
  openSavedDeck: (input) => callAction(() => openSavedDeckAction(input)),
  renameDeck: (input) => callAction(() => renameDeckAction(input)),
  duplicateDeck: (input) => callAction(() => duplicateDeckAction(input)),
  setDeckVisibility: (input) => callAction(() => setDeckVisibilityAction(input)),
  setDeckBuilt: (input) => callAction(() => setDeckBuiltAction(input)),
  copyDeck: (input) => callAction(() => copyDeckAction(input)),
  deleteDeck: (input) => callAction(() => deleteDeckAction(input)),
  exportDeck: notYet,
  castVote: (input) => postWrite("/api/votes", input),
  recordRecEvent: (input) => postWrite("/api/rec-events", input),
  recordRecEvents: (input) => postWrite("/api/rec-events", input),
  setFavorite: notYet,
  adminSetTagDisabled: notYet,
  dealRaterCards: (input) => callAction(() => dealRaterCardsAction(input)),
  submitFeedback: (input) => callAction(() => submitFeedbackAction(input)),
  reportClientError: (input) => callAction(() => reportClientErrorAction(input)),
  recordJourneyStart: (input) => callAction(() => recordJourneyStartAction(input)),
  recordStep: (input) => postWrite("/api/steps", input),
  recordBuyPress: (input) => postWrite("/api/buy-presses", input),
  getMyAffiliatePreferred: () => callAction(() => getMyAffiliatePreferredAction()),
  setMyAffiliatePreferred: (input) => callAction(() => setMyAffiliatePreferredAction(input)),
  getMyTours: () => callAction(() => getMyToursAction()),
  addMyToursSeen: (input) => callAction(() => addMyToursSeenAction(input)),
  setMyToursOn: (input) => callAction(() => setMyToursOnAction(input)),
};

/** Card lookups run as GET Route Handlers, so the CDN can keep results and searches don't queue behind actions. */
export const realCatalog: CatalogApi = {
  async searchCards(input, options) {
    const { q, commanderEligible, limit, colorIdentity, cardTypes, manaValues, offset, sort, ownedOnly, partnerFor } = input;
    const params = new URLSearchParams({ q });
    if (commanderEligible) params.set("commander", "1");
    if (limit !== undefined) params.set("limit", String(limit));
    if (colorIdentity !== undefined) params.set("colors", colorIdentity);
    // Sorted, so the same filters in a different click order are the same URL and share the CDN's cached answer.
    if (cardTypes?.length) params.set("type", [...cardTypes].sort().join(","));
    if (manaValues?.length) params.set("mv", [...manaValues].sort((a, b) => a - b).join(","));
    if (offset !== undefined) params.set("offset", String(offset));
    if (sort !== undefined) params.set("sort", sort);
    if (partnerFor !== undefined) params.set("partner", String(partnerFor));
    const signal = options?.signal ? { signal: options.signal } : {};
    try {
      // A search limited to a collection is private and can carry thousands of card ids, so it goes as a POST body.
      const res =
        ownedOnly === undefined
          ? await fetch(`/api/cards/search?${params.toString()}`, signal)
          : await fetch("/api/cards/search", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(input),
              ...signal,
            });
      // Which backend answered, in the console, because the alternative is reading server logs. `x-vercel-cache: HIT`
      // means the edge answered and no function ran, so the source is whatever was true when that entry was cached —
      // add `&fresh=1` to bypass it.
      console.info(
        `[search] ${res.headers.get("x-search-source") ?? "unknown"}` + ` (cache: ${res.headers.get("x-vercel-cache") ?? "none"})`,
      );
      return (await res.json()) as Result<CardSummary[]>;
    } catch {
      // An abort lands here too. The caller asked for this one to stop, and its own request counter discards the
      // answer, so there is nothing to tell apart: a search it no longer wants cannot be an error it has to show.
      return { ok: false, error: offline };
    }
  },

  async searchPage(input, options) {
    // A search limited to a collection is private and can carry thousands of card ids, so it goes as a POST body.
    if (input.ownedOnly !== undefined) return post<CardSearchPage>("/api/cards/search/page", input);
    const { q, sort, offset, limit, commanderEligible, colorIdentity, cardTypes, manaValues, partnerFor, store } = input;
    const params = new URLSearchParams({ q });
    if (sort !== undefined) params.set("sort", sort);
    if (store !== undefined) params.set("store", store);
    if (offset !== undefined) params.set("offset", String(offset));
    if (limit !== undefined) params.set("limit", String(limit));
    if (commanderEligible) params.set("commander", "1");
    if (colorIdentity !== undefined) params.set("colors", colorIdentity);
    if (cardTypes?.length) params.set("type", [...cardTypes].sort().join(","));
    if (manaValues?.length) params.set("mv", [...manaValues].sort((a, b) => a - b).join(","));
    if (partnerFor !== undefined) params.set("partner", String(partnerFor));
    return get<CardSearchPage>(`/api/cards/search/page?${params.toString()}`, options?.signal);
  },

  searchCardIds: (q, options) => {
    const params = new URLSearchParams({ q, ...(options?.store ? { store: options.store } : {}) });
    return get<CardId[]>(`/api/cards/search/ids?${params.toString()}`, options?.signal);
  },

  // POST, not GET: a hundred card ids do not belong in a URL. The answer is the same for everyone, so the
  // route still sets cache headers.
  cardTags: (input) => post("/api/cards/tags", input),
  cardRules: (input) => post("/api/cards/rules", input),
  storePrices: (input) => post("/api/cards/store-prices", input),
  collectionCards: (input) => post("/api/cards/collection", input),
};
