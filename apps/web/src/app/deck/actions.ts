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
  DeckInput,
  ImportDeckUrlResult,
  ParseDeckResult,
  ResolveCollectionResult,
  Result,
} from "@mtg/core/contract";
import { DECK_SITES, SHARE_SITE_NAMES, shareLink, type ShareLink } from "@mtg/core/parse";
import {
  analyzeDeckInputSchema,
  commanderInputSchema,
  commanderRequestInputSchema,
  deckTooLong,
  importDeckInputSchema,
  MAX_DECKLIST_CHARS,
  parseDeckInputSchema,
  parseInput,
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
import { createPublicClient, type PublicClient } from "@/lib/server/supabase";
import { createAdminClient } from "@/lib/server/supabase-admin";
import { isOwnRequest } from "@/lib/server/own-traffic";
import { visitorKey } from "@/lib/server/visitor";
import { logError } from "@/lib/server/error-log";
import { CARD_DB_UNAVAILABLE_MESSAGE } from "@/lib/constants";
import { adviceFor, adviceMessage, LINK_SITE_NAMES } from "@/lib/import-guides";

const failure = (code: ApiError["code"], message: string): Result<never> => ({ ok: false, error: { code, message } });

const unavailable = (area: string, err: unknown): Result<never> => {
  logError({ area, error: err, code: "UPSTREAM_UNAVAILABLE", shown: CARD_DB_UNAVAILABLE_MESSAGE });
  return failure("UPSTREAM_UNAVAILABLE", CARD_DB_UNAVAILABLE_MESSAGE);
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

/**
 * Why a link that isn't a deck we can fetch can't be imported, and what to do instead. The box answers these links
 * itself (`ImportGuide`), in the same words, so only a link from a site we don't know usually gets here.
 */
function linkRefusal(link: Exclude<ShareLink, { kind: "deck" }> | null): Result<never> {
  const advice = link && adviceFor(link, "deck");
  if (!advice) {
    return failure(
      "VALIDATION",
      `Paste a link to a deck on ${LINK_SITE_NAMES.slice(0, -1).join(", ")} or ${LINK_SITE_NAMES.at(-1)}, or paste the list itself.`,
    );
  }
  return failure(link.kind === "export" ? "UPSTREAM_NOT_AUTHORIZED" : "VALIDATION", adviceMessage(advice));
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
    // The page can be megabytes long; the parser gets no more than a player could paste.
    if (text.length > MAX_DECKLIST_CHARS) return failure("PAYLOAD_TOO_LARGE", `That ${name} deck is too long to import.`);
    // Without `leftOut`: this text is the adapter's, not something the player pasted.
    const { lines, analysis } = await resolveDecklist(db, text);
    const tooLong = analysis && deckTooLong(analysis.deck);
    if (tooLong) return { ok: false, error: tooLong };
    return { ok: true, data: { lines, analysis, source: site, sourceUrl } };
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

/**
 * Counts one journey started (v42): a counter per hour and per account, for the admin home. Shares the events budget
 * with the rec events, since it fires at the same pace. Written with the service role: no visitor can call the count
 * directly, so the numbers only move through this rate-limited door. Our own scripts and previews aren't counted.
 */
export async function recordJourneyStartAction(input: Parameters<ActionsApi["recordJourneyStart"]>[0]): Promise<Result<null>> {
  const parsed = parseInput(recordJourneyStartInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const db = await createAuthClient();
    const h = await headers();
    const [limited, claims] = await Promise.all([checkRateLimit(db, "events", visitorKey(h)), db.auth.getClaims()]);
    if (limited) return { ok: false, error: limited };
    if (isOwnRequest(h)) return { ok: true, data: null };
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
