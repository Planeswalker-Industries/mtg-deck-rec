import type { Result, StorePrices } from "@mtg/core/contract";
import { parseInput, storePricesInputSchema } from "@mtg/core/schemas";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { errorResponse } from "@/lib/server/recs-route";
import { fetchStorePrices } from "@/lib/server/store-prices";
import { createPublicClient } from "@/lib/server/supabase";
import { visitorKey } from "@/lib/server/visitor";
import { logError } from "@/lib/server/error-log";

/** Store prices change at most hourly (the worker's sync), so ten minutes at the edge keeps a cart's totals close. */
const STORE_PRICES_CACHE_SECONDS = 600;

/**
 * POST /api/cards/store-prices (v54): Mana Pool's and Card Kingdom's prices for a cart's cards, for the Buy dropdown's
 * totals. A POST like /api/cards/rules, since a cart's ids do not belong in a URL; the answer is the same for everyone.
 */
export async function POST(request: Request): Promise<Response> {
  const db = createPublicClient();
  const limited = await checkRateLimit(db, "search", visitorKey(request.headers));
  if (limited) return errorResponse(limited);

  const input = parseInput(storePricesInputSchema, await request.json().catch(() => null));
  if (!input.ok) return errorResponse(input.error);

  try {
    const data = await fetchStorePrices(db, input.data.cardIds);
    return Response.json({ ok: true, data } satisfies Result<StorePrices[]>, {
      headers: { "Cache-Control": `public, s-maxage=${STORE_PRICES_CACHE_SECONDS}, stale-while-revalidate=${STORE_PRICES_CACHE_SECONDS}` },
    });
  } catch (err) {
    logError({ area: "api.cards.store-prices", error: err });
    return errorResponse({ code: "UPSTREAM_UNAVAILABLE", message: "Couldn't load store prices. Try again in a moment." });
  }
}
