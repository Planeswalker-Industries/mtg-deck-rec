import type { Result } from "@mtg/core/contract";
import { parseInput, recEventInputSchema, recEventsInputSchema } from "@mtg/core/schemas";
import { CARD_DB_UNAVAILABLE_MESSAGE } from "@/lib/constants";
import { createAuthClient } from "@/lib/server/auth";
import { logError } from "@/lib/server/error-log";
import { isOwnRequest } from "@/lib/server/own-traffic";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { recordRecEvents, RecEventRefused } from "@/lib/server/rec-events";
import { errorResponse, refuseNonJson } from "@/lib/server/recs-route";
import { createAdminClient } from "@/lib/server/supabase-admin";
import { visitorKey } from "@/lib/server/visitor";

/**
 * POST /api/rec-events: a suggestion list shown, or a card from it taken or passed on, for the live accept rate (T065).
 * The body is one event, or `{ events }` for many of one list (v40), rate limited once per call. Works signed out. The
 * events are written with the secret key, keyed to the account from the session or to the request's visitor key: the
 * database takes events from the server only, so nobody can write them with keys of their own choosing. Our own scripts
 * and previews are answered the same and write none. A Route Handler, not a Server Action, so Save never waits behind a
 * sitting's events (T068).
 */
export async function POST(request: Request): Promise<Response> {
  const refused = refuseNonJson(request);
  if (refused) return refused;
  const body: unknown = await request.json().catch(() => null);
  const many = typeof body === "object" && body !== null && "events" in body;
  const input = many ? parseInput(recEventsInputSchema, body) : parseInput(recEventInputSchema, body);
  if (!input.ok) return errorResponse(input.error);
  const events = "events" in input.data ? input.data.events : [input.data];
  try {
    const db = await createAuthClient();
    const visitor = visitorKey(request.headers);
    const [limited, claims] = await Promise.all([checkRateLimit(db, "events", visitor), db.auth.getClaims()]);
    if (limited) return errorResponse(limited);
    if (!isOwnRequest(request.headers)) {
      await recordRecEvents(createAdminClient(), events, visitor, claims.data?.claims?.sub ?? null);
    }
    return Response.json({ ok: true, data: null } satisfies Result<null>);
  } catch (err) {
    if (err instanceof RecEventRefused) return errorResponse({ code: "VALIDATION", message: "That event isn't valid." });
    const area = many ? "deck.recordRecEvents" : "deck.recordRecEvent";
    logError({ area, error: err, code: "UPSTREAM_UNAVAILABLE", shown: CARD_DB_UNAVAILABLE_MESSAGE });
    return errorResponse({ code: "UPSTREAM_UNAVAILABLE", message: CARD_DB_UNAVAILABLE_MESSAGE });
  }
}
