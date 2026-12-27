import type { CardSearchPage, CardSearchPageInput, Result } from "@mtg/core/contract";
import { parseInput, searchPageInputSchema } from "@mtg/core/schemas";
import { STORE_PRICED_CACHE } from "@/lib/constants";
import { searchPage, SearchTimeoutError, type CardPageQuery } from "@/lib/server/card-query";
import { logError } from "@/lib/server/error-log";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { accountOwnedIds, errorResponse } from "@/lib/server/recs-route";
import { createPublicClient } from "@/lib/server/supabase";
import { visitorKey } from "@/lib/server/visitor";

/** As on /api/cards/search: public searches are the same for everyone, so the CDN keeps them. */
const PUBLIC_CACHE = "public, s-maxage=3600, stale-while-revalidate=86400";

/**
 * GET /api/cards/search/page?q=t:dragon+id:gruul&sort=mv_asc&offset=24: a page of a search that may hold codes, with
 * its total. `commander=1`, `colors`, `type`, `mv` and `partner` narrow it as on /api/cards/search. `store` names whose
 * prices `usd:` and the price sorts read. `x-search-source` names what answered, and `&fresh=1` answers past the CDN.
 */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const number = (key: string) => {
    const value = params.get(key);
    return value ? Number(value) : undefined;
  };
  const list = (key: string) => (params.get(key) ?? "").split(",").filter((part) => part !== "");
  const colors = params.get("colors");
  const sort = params.get("sort");
  const types = list("type");
  const manaValues = list("mv");
  const offset = number("offset");
  const limit = number("limit");
  const partner = number("partner");
  const store = params.get("store");
  return respond(
    request,
    {
      q: params.get("q") ?? "",
      ...(sort ? { sort } : {}),
      ...(offset !== undefined ? { offset } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(params.get("commander") === "1" ? { commanderEligible: true } : {}),
      ...(colors !== null ? { colorIdentity: colors } : {}),
      ...(types.length > 0 ? { cardTypes: types } : {}),
      ...(manaValues.length > 0 ? { manaValues: manaValues.map(Number) } : {}),
      ...(partner !== undefined ? { partnerFor: partner } : {}),
      ...(store ? { store } : {}),
    },
    // A search read at a store's prices is kept no longer than those prices are.
    params.get("fresh") === "1" ? "no-store" : store ? STORE_PRICED_CACHE : PUBLIC_CACHE,
  );
}

/** POST /api/cards/search/page: the same, limited to a collection (`ownedOnly`); private and never cached. */
export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse({ code: "VALIDATION", message: "The search wasn't valid JSON." });
  }
  return respond(request, body, "private, no-store");
}

async function respond(request: Request, raw: unknown, cacheControl: string): Promise<Response> {
  const db = createPublicClient();
  const limited = await checkRateLimit(db, "search", visitorKey(request.headers));
  if (limited) return errorResponse(limited);

  const input = parseInput(searchPageInputSchema, raw);
  if (!input.ok) return errorResponse(input.error);

  try {
    const query = await withOwnedIds(input.data);
    if (!query) return errorResponse({ code: "UNAUTHENTICATED", message: "Sign in to search your saved collection." });
    const { page, source } = await searchPage(db, query);
    return Response.json({ ok: true, data: page } satisfies Result<CardSearchPage>, {
      headers: { "Cache-Control": cacheControl, "x-search-source": source },
    });
  } catch (err) {
    // Sizes only: what the player typed never goes on a ticket.
    const slow = err instanceof SearchTimeoutError;
    logError({
      area: "api.cards.searchPage",
      error: err,
      ...(slow ? { level: "warning" as const } : {}),
      context: { chars: input.data.q.length, offset: input.data.offset ?? 0 },
    });
    return errorResponse({
      code: "UPSTREAM_UNAVAILABLE",
      message: slow ? "That search took too long. Narrow it and try again." : "Couldn't search cards. Try again in a moment.",
    });
  }
}

/** The search with its collection as card ids; null when it asks for an account collection and nobody is signed in. */
async function withOwnedIds({ ownedOnly, ...rest }: CardSearchPageInput): Promise<CardPageQuery | null> {
  if (ownedOnly === undefined) return rest;
  const ownedCardIds = ownedOnly.kind === "session" ? ownedOnly.ownedCardIds : await accountOwnedIds();
  return ownedCardIds === null ? null : { ...rest, ownedCardIds };
}
