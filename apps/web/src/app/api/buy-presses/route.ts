import type { Result } from "@mtg/core/contract";
import { parseInput, recordBuyPressInputSchema } from "@mtg/core/schemas";
import { CARD_DB_UNAVAILABLE_MESSAGE } from "@/lib/constants";
import { createAuthClient } from "@/lib/server/auth";
import { recordBuyPress } from "@/lib/server/buy-presses";
import { logError } from "@/lib/server/error-log";
import { isOwnRequest } from "@/lib/server/own-traffic";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { errorResponse, refuseNonJson } from "@/lib/server/recs-route";
import { createAdminClient } from "@/lib/server/supabase-admin";
import { visitorKey } from "@/lib/server/visitor";

/**
 * POST /api/buy-presses: counts one browser session following a store link (v61). Works signed out. Whether someone is
 * signed in comes from the session, never the body, and neither the account nor the visitor key is stored with the count.
 * Our own scripts and previews are answered the same and not counted. A Route Handler, not a Server Action, so Save never
 * waits behind it (T068).
 */
export async function POST(request: Request): Promise<Response> {
  const refused = refuseNonJson(request);
  if (refused) return refused;
  const input = parseInput(recordBuyPressInputSchema, await request.json().catch(() => null));
  if (!input.ok) return errorResponse(input.error);
  try {
    const db = await createAuthClient();
    const [limited, claims] = await Promise.all([checkRateLimit(db, "events", visitorKey(request.headers)), db.auth.getClaims()]);
    if (limited) return errorResponse(limited);
    if (!isOwnRequest(request.headers)) await recordBuyPress(createAdminClient(), input.data, Boolean(claims.data?.claims?.sub));
    return Response.json({ ok: true, data: null } satisfies Result<null>);
  } catch (err) {
    logError({ area: "buyPresses.record", error: err, code: "UPSTREAM_UNAVAILABLE", shown: CARD_DB_UNAVAILABLE_MESSAGE });
    return errorResponse({ code: "UPSTREAM_UNAVAILABLE", message: CARD_DB_UNAVAILABLE_MESSAGE });
  }
}
