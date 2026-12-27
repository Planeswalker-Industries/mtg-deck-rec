import type { CardId, Result } from "@mtg/core/contract";
import { parseInput, searchCardIdsInputSchema } from "@mtg/core/schemas";
import { STORE_PRICED_CACHE } from "@/lib/constants";
import { searchCardIds, SearchTimeoutError } from "@/lib/server/card-query";
import { logError } from "@/lib/server/error-log";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { errorResponse } from "@/lib/server/recs-route";
import { createPublicClient } from "@/lib/server/supabase";
import { visitorKey } from "@/lib/server/visitor";

/** The same for everyone, whoever's collection it narrows afterwards, so the CDN keeps it. */
const PUBLIC_CACHE = "public, s-maxage=3600, stale-while-revalidate=86400";

/**
 * GET /api/cards/search/ids?q=t:elf: every card a code search finds, as ids. My Collection keeps the ones it holds, so
 * nothing about a collection is sent. `store` names whose prices `usd:` reads.
 */
export async function GET(request: Request): Promise<Response> {
  const db = createPublicClient();
  const limited = await checkRateLimit(db, "search", visitorKey(request.headers));
  if (limited) return errorResponse(limited);

  const params = new URL(request.url).searchParams;
  const store = params.get("store");
  const input = parseInput(searchCardIdsInputSchema, { q: params.get("q") ?? "", ...(store ? { store } : {}) });
  if (!input.ok) return errorResponse(input.error);

  try {
    const ids = await searchCardIds(db, input.data.q, input.data.store);
    if (ids === null) return errorResponse({ code: "VALIDATION", message: "That search has no codes." });
    return Response.json({ ok: true, data: ids } satisfies Result<CardId[]>, {
      // A search read at a store's prices is kept no longer than those prices are.
      headers: { "Cache-Control": input.data.store ? STORE_PRICED_CACHE : PUBLIC_CACHE },
    });
  } catch (err) {
    const slow = err instanceof SearchTimeoutError;
    logError({
      area: "api.cards.searchIds",
      error: err,
      ...(slow ? { level: "warning" as const } : {}),
      context: { chars: input.data.q.length },
    });
    return errorResponse({
      code: "UPSTREAM_UNAVAILABLE",
      message: slow ? "That search took too long. Narrow it and try again." : "Couldn't search cards. Try again in a moment.",
    });
  }
}
