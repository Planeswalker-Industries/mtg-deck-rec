"use server";

import { updateTag } from "next/cache";
import { headers } from "next/headers";
import type {
  ActionsApi,
  ApiError,
  CollectionRowInput,
  CommanderCoverage,
  CommanderRequest,
  DeckAnalysis,
  DeckCoverageResult,
  DeckInput,
  ImportDeckUrlResult,
  ParseDeckResult,
  ResolveCollectionResult,
  Result,
  VoteSummary,
} from "@mtg/core/contract";
import { DECK_SITES, isDeckLinkSource, SHARE_SITE_NAMES, shareLink, type ShareLink } from "@mtg/core/parse";
import {
  analyzeDeckInputSchema,
  castVoteInputSchema,
  commanderInputSchema,
  commanderRequestInputSchema,
  deckCoverageInputSchema,
  deckTooLong,
  importDeckInputSchema,
  parseDeckInputSchema,
  parseInput,
  recEventInputSchema,
  recEventsInputSchema,
  recordJourneyStartInputSchema,
  resolveCollectionRowsInputSchema,
} from "@mtg/core/schemas";
import {
  CommanderRequestRefused,
  getCommanderCoverage,
  getCommanderRequest,
  requestCommanderDecks,
  type CommanderRequestRefusal,
} from "@/lib/server/commander-requests";
import { resolveCollectionRows } from "@/lib/server/collections";
import { analyzeDeckById, resolveDecklist } from "@/lib/server/deck";
import { fetchShareLink } from "@/lib/server/share-import";
import { checkRateLimit, type RateLimitBucket } from "@/lib/server/rate-limit";
import { createAuthClient } from "@/lib/server/auth";
import { accountCollectionCopies } from "@/lib/server/account-collection";
import { sessionCopies } from "@mtg/core/collection";
import { CoverageCardNotFound, loadDeckCoverage } from "@/lib/server/deck-coverage";
import { createPublicClient, type PublicClient } from "@/lib/server/supabase";
import { createAdminClient } from "@/lib/server/supabase-admin";
import { visitorKey } from "@/lib/server/visitor";
import { recordRecEvent, recordRecEvents, RecEventRefused } from "@/lib/server/rec-events";
import { castSwapVote, VoteRefused, type VoteRefusal } from "@/lib/server/votes";
import { logError } from "@/lib/server/error-log";

const failure = (code: ApiError["code"], message: string): Result<never> => ({ ok: false, error: { code, message } });

const UNAVAILABLE_MESSAGE = "Couldn't reach the card database. Try again in a moment.";

const unavailable = (area: string, err: unknown): Result<never> => {
  logError({ area, error: err, code: "UPSTREAM_UNAVAILABLE", shown: UNAVAILABLE_MESSAGE });
  return failure("UPSTREAM_UNAVAILABLE", UNAVAILABLE_MESSAGE);
};

interface ActionScope {
  db: PublicClient;
  visitor: string;
  /** Set when the visitor's budget for this kind of action is spent. */
  limited: Result<never> | null;
}

/** A database client for one action call, the visitor's key, and whether they're over their request budget. */
async function begin(bucket: RateLimitBucket): Promise<ActionScope> {
  const db = createPublicClient();
  const visitor = visitorKey(await headers());
  const error = await checkRateLimit(db, bucket, visitor);
  return { db, visitor, limited: error ? { ok: false, error } : null };
}

export async function parseDeckAction(input: { text: string }): Promise<Result<ParseDeckResult>> {
  const parsed = parseInput(parseDeckInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const { db, limited } = await begin("deck");
    if (limited) return limited;
    const resolved = await resolveDecklist(db, parsed.data.text);
    const tooLong = resolved.analysis && deckTooLong(resolved.analysis.deck);
    return tooLong ? { ok: false, error: tooLong } : { ok: true, data: resolved };
  } catch (err) {
    return unavailable("deck.parseDeck", err);
  }
}

/** Why a link that isn't a deck we can fetch can't be imported, and what to do instead. */
function linkRefusal(link: Exclude<ShareLink, { kind: "deck" }> | null): Result<never> {
  if (!link) {
    const sites = Object.keys(DECK_SITES)
      .filter(isDeckLinkSource)
      .map((site) => SHARE_SITE_NAMES[site]);
    return failure(
      "VALIDATION",
      `Paste a link to a deck on ${sites.slice(0, -1).join(", ")} or ${sites.at(-1)}, or paste the list itself.`,
    );
  }
  const name = SHARE_SITE_NAMES[link.site];
  if (link.kind === "collection") {
    return failure("VALIDATION", "That's a link to a collection. Import it on the Collection page, or paste a deck's link here.");
  }
  if (link.kind === "other") {
    return failure(
      "VALIDATION",
      link.site === "edhrec"
        ? "That EDHREC link isn't a decklist. Open the commander's Average Deck page and paste its link."
        : `That ${name} link isn't a deck. Open the deck's own page and paste its link.`,
    );
  }
  return failure(
    "UPSTREAM_NOT_AUTHORIZED",
    link.site === "edhrec"
      ? "EDHREC's pages for single decks can't be imported. Paste the link to the site the deck came from, or paste the list here."
      : `${name} links can't be imported. In ${name}, export the deck as text, copy the list, and paste it here.`,
  );
}

/**
 * Imports a public deck from its link: one request to its site when the user asks, then the same parsing and name
 * resolution as pasted text. `DECK_SITES` lists the sites; every other link is refused with what to do instead.
 */
export async function importDeckFromUrlAction(input: { url: string }): Promise<Result<ImportDeckUrlResult>> {
  const parsed = parseInput(importDeckInputSchema, input);
  if (!parsed.ok) return parsed;
  const link = shareLink(parsed.data.url);
  if (link?.kind !== "deck") return linkRefusal(link);
  const { site, requestUrl, sourceUrl } = link;
  const name = SHARE_SITE_NAMES[site];

  try {
    const { db, limited } = await begin("import");
    if (limited) return limited;
    const { expects, read } = DECK_SITES[site];
    const fetched = await fetchShareLink(db, { source: site, url: requestUrl, expects, what: "deck" });
    if (!fetched.ok) return { ok: false, error: fetched.error };

    const text = read(fetched.body);
    if (text === null) {
      const shown = `${name} didn't send a deck we could read. Export the deck as text in ${name} and paste it here instead.`;
      // The link stays out of the ticket: its address can hold the deck's name.
      logError({
        area: `shareImport.${site}.unreadable`,
        error: `${name}'s deck page isn't in the layout we read`,
        code: "UPSTREAM_UNAVAILABLE",
        shown,
        context: { chars: fetched.body.length },
      });
      return failure("UPSTREAM_UNAVAILABLE", shown);
    }
    const resolved = await resolveDecklist(db, text);
    const tooLong = resolved.analysis && deckTooLong(resolved.analysis.deck);
    if (tooLong) return { ok: false, error: tooLong };
    return { ok: true, data: { ...resolved, source: site, sourceUrl } };
  } catch (err) {
    return unavailable("deck.importDeckFromUrl", err);
  }
}

export async function analyzeDeckAction(input: { deck: DeckInput }): Promise<Result<DeckAnalysis>> {
  const parsed = parseInput(analyzeDeckInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const { db, limited } = await begin("deck");
    if (limited) return limited;
    return { ok: true, data: await analyzeDeckById(db, parsed.data.deck) };
  } catch (err) {
    return unavailable("deck.analyzeDeck", err);
  }
}

/** Private, uncached coverage of the working deck; account copies come only from the visitor's authenticated session. */
export async function getDeckCoverageAction(input: Parameters<ActionsApi["getDeckCoverage"]>[0]): Promise<Result<DeckCoverageResult>> {
  const parsed = parseInput(deckCoverageInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const { db, limited } = await begin("collection");
    if (limited) return limited;
    const { deck, ownership } = parsed.data;
    if (ownership.kind === "account") {
      const auth = await createAuthClient();
      const { data, error } = await auth.auth.getUser();
      if (error || !data.user) return failure("UNAUTHENTICATED", "Sign in to use your saved collection.");
      return { ok: true, data: await loadDeckCoverage(db, deck, accountCollectionCopies(auth, ownership.deckId)) };
    }
    return { ok: true, data: await loadDeckCoverage(db, deck, sessionCopies(ownership)!) };
  } catch (err) {
    if (err instanceof CoverageCardNotFound) return failure("NOT_FOUND", err.message);
    return unavailable("deck.getDeckCoverage", err);
  }
}

/** Matches up to 2,000 exported collection rows to printings and cards. Works without an account. */
export async function resolveCollectionRowsAction(input: { rows: CollectionRowInput[] }): Promise<Result<ResolveCollectionResult>> {
  const parsed = parseInput(resolveCollectionRowsInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const { db, limited } = await begin("collection");
    if (limited) return limited;
    return { ok: true, data: await resolveCollectionRows(db, parsed.data.rows) };
  } catch (err) {
    return unavailable("deck.resolveCollectionRows", err);
  }
}

/** Lookups this server instance has already refreshed cached pages and swap data for. */
const refreshedLookups = new Set<string>();

/** A finished lookup rebuilt the play-rate stats, so cached commander and card pages and swap pools are out of date. */
function refreshCachesAfter(request: CommanderRequest | null) {
  if (request?.status !== "done" || refreshedLookups.has(request.id)) return;
  refreshedLookups.add(request.id);
  updateTag("corpus");
  updateTag("recs");
}

const refusalMessages: Record<CommanderRequestRefusal, Result<never>> = {
  RATE_LIMITED: failure("RATE_LIMITED", "You've started several deck lookups in the last hour. Try again later."),
  QUEUE_FULL: failure("RATE_LIMITED", "Lots of deck lookups are waiting right now. Try again in a few minutes."),
  NOT_A_COMMANDER: failure("VALIDATION", "That card can't lead a Commander deck."),
};

export async function getCommanderCoverageAction(input: { commanderId: number }): Promise<Result<CommanderCoverage>> {
  const parsed = parseInput(commanderInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const { db, visitor, limited } = await begin("lookup");
    if (limited) return limited;
    const coverage = await getCommanderCoverage(db, parsed.data.commanderId, visitor);
    refreshCachesAfter(coverage.request);
    return { ok: true, data: coverage };
  } catch (err) {
    return unavailable("deck.getCommanderCoverage", err);
  }
}

export async function requestCommanderDecksAction(input: { commanderId: number }): Promise<Result<CommanderRequest>> {
  const parsed = parseInput(commanderInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const { db, visitor, limited } = await begin("lookup");
    if (limited) return limited;
    const request = await requestCommanderDecks(db, parsed.data.commanderId, visitor);
    refreshCachesAfter(request);
    return { ok: true, data: request };
  } catch (err) {
    if (err instanceof CommanderRequestRefused) return refusalMessages[err.reason];
    return unavailable("deck.requestCommanderDecks", err);
  }
}

const voteRefusals: Record<VoteRefusal, Result<never>> = {
  VOTER_REQUIRED: failure("VALIDATION", "Couldn't tell who's voting. Reload the page and try again."),
  INVALID_VOTE: failure("VALIDATION", "That vote isn't valid."),
  UNKNOWN_CARD: failure("NOT_FOUND", "One of those cards isn't in the catalog anymore."),
};

/**
 * Records a swipe vote: whether the replacement is a good swap for the target. Works signed out; the session client goes
 * along so the database can key a signed-in vote to the account.
 */
export async function castVoteAction(input: Parameters<ActionsApi["castVote"]>[0]): Promise<Result<VoteSummary>> {
  const parsed = parseInput(castVoteInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const db = await createAuthClient();
    const visitor = visitorKey(await headers());
    const limited = await checkRateLimit(db, "vote", visitor);
    if (limited) return { ok: false, error: limited };
    return { ok: true, data: await castSwapVote(db, parsed.data, visitor) };
  } catch (err) {
    if (err instanceof VoteRefused) return voteRefusals[err.reason];
    return unavailable("deck.castVote", err);
  }
}

/**
 * Records a suggestion list shown, or a card from it taken or passed on, for the live accept rate (T065). Works signed
 * out. The event is written with the secret key, keyed to the account from the session or to the request's visitor
 * key: the database takes events from the server only, so nobody can write them with keys of their own choosing.
 */
export async function recordRecEventAction(input: Parameters<ActionsApi["recordRecEvent"]>[0]): Promise<Result<null>> {
  const parsed = parseInput(recEventInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const db = await createAuthClient();
    const visitor = visitorKey(await headers());
    const [limited, claims] = await Promise.all([checkRateLimit(db, "events", visitor), db.auth.getClaims()]);
    if (limited) return { ok: false, error: limited };
    await recordRecEvent(createAdminClient(), parsed.data, visitor, claims.data?.claims?.sub ?? null);
    return { ok: true, data: null };
  } catch (err) {
    if (err instanceof RecEventRefused) return failure("VALIDATION", "That event isn't valid.");
    return unavailable("deck.recordRecEvent", err);
  }
}

/**
 * Records many events of one list in one call (v40): a build's acceptance, or a Cut step's decisions. Rate limited once
 * per call, written as recordRecEventAction writes one.
 */
export async function recordRecEventsAction(input: Parameters<ActionsApi["recordRecEvents"]>[0]): Promise<Result<null>> {
  const parsed = parseInput(recEventsInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const db = await createAuthClient();
    const visitor = visitorKey(await headers());
    const [limited, claims] = await Promise.all([checkRateLimit(db, "events", visitor), db.auth.getClaims()]);
    if (limited) return { ok: false, error: limited };
    await recordRecEvents(createAdminClient(), parsed.data.events, visitor, claims.data?.claims?.sub ?? null);
    return { ok: true, data: null };
  } catch (err) {
    if (err instanceof RecEventRefused) return failure("VALIDATION", "That event isn't valid.");
    return unavailable("deck.recordRecEvents", err);
  }
}

/**
 * Counts one journey started (v42): a counter per hour and per account, for the admin home. Shares the events budget
 * with the rec events, since it fires at the same pace. Written with the service role: no visitor can call the count
 * directly, so the numbers only move through this rate-limited door.
 */
export async function recordJourneyStartAction(input: Parameters<ActionsApi["recordJourneyStart"]>[0]): Promise<Result<null>> {
  const parsed = parseInput(recordJourneyStartInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const db = await createAuthClient();
    const [limited, claims] = await Promise.all([checkRateLimit(db, "events", visitorKey(await headers())), db.auth.getClaims()]);
    if (limited) return { ok: false, error: limited };
    const { error } = await createAdminClient().rpc("record_journey_start", {
      p_kind: parsed.data.kind,
      ...(claims.data?.claims?.sub ? { p_user_id: claims.data.claims.sub } : {}),
    });
    if (error) throw error;
    return { ok: true, data: null };
  } catch (err) {
    return unavailable("deck.recordJourneyStart", err);
  }
}

export async function getCommanderRequestAction(input: { requestId: string }): Promise<Result<CommanderRequest>> {
  const parsed = parseInput(commanderRequestInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const { db, visitor, limited } = await begin("lookup");
    if (limited) return limited;
    const request = await getCommanderRequest(db, Number(parsed.data.requestId), visitor);
    if (!request) return failure("NOT_FOUND", "That deck lookup doesn't exist.");
    refreshCachesAfter(request);
    return { ok: true, data: request };
  } catch (err) {
    return unavailable("deck.getCommanderRequest", err);
  }
}
