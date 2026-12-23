import type { ApiError, DeckCoverageResult, Result } from "@mtg/core/contract";
import { sessionCopies } from "@mtg/core/collection";
import { deckCoverageInputSchema, parseInput } from "@mtg/core/schemas";
import { CARD_DB_UNAVAILABLE_MESSAGE } from "@/lib/constants";
import { accountCollectionCopies } from "@/lib/server/account-collection";
import { createAuthClient } from "@/lib/server/auth";
import { CoverageCardNotFound, loadDeckCoverage } from "@/lib/server/deck-coverage";
import { logError } from "@/lib/server/error-log";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { errorResponse, refuseNonJson } from "@/lib/server/recs-route";
import { createPublicClient } from "@/lib/server/supabase";
import { visitorKey } from "@/lib/server/visitor";

const SIGN_IN: ApiError = { code: "UNAUTHENTICATED", message: "Sign in to use your saved collection." };

/**
 * POST /api/deck-coverage: private, uncached coverage of the working deck; account copies come only from the visitor's
 * authenticated session. A Route Handler, not a Server Action, because each pick with a collection asks again and Save
 * would wait behind it (T068).
 */
export async function POST(request: Request): Promise<Response> {
  const refused = refuseNonJson(request);
  if (refused) return refused;
  const input = parseInput(deckCoverageInputSchema, await request.json().catch(() => null));
  if (!input.ok) return errorResponse(input.error);
  try {
    const db = createPublicClient();
    const limited = await checkRateLimit(db, "collection", visitorKey(request.headers));
    if (limited) return errorResponse(limited);
    const { deck, ownership } = input.data;
    let copies: Parameters<typeof loadDeckCoverage>[2];
    if (ownership.kind === "account") {
      const auth = await createAuthClient();
      const { data, error } = await auth.auth.getUser();
      if (error || !data.user) return errorResponse(SIGN_IN);
      copies = accountCollectionCopies(auth, ownership.deckId);
    } else {
      copies = sessionCopies(ownership)!;
    }
    return Response.json({ ok: true, data: await loadDeckCoverage(db, deck, copies) } satisfies Result<DeckCoverageResult>);
  } catch (err) {
    if (err instanceof CoverageCardNotFound) return errorResponse({ code: "NOT_FOUND", message: err.message });
    logError({ area: "deck.getDeckCoverage", error: err, code: "UPSTREAM_UNAVAILABLE", shown: CARD_DB_UNAVAILABLE_MESSAGE });
    return errorResponse({ code: "UPSTREAM_UNAVAILABLE", message: CARD_DB_UNAVAILABLE_MESSAGE });
  }
}
