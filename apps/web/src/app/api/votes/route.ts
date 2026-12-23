import type { ApiError, Result, VoteSummary } from "@mtg/core/contract";
import { castVoteInputSchema, parseInput } from "@mtg/core/schemas";
import { CARD_DB_UNAVAILABLE_MESSAGE } from "@/lib/constants";
import { createAuthClient } from "@/lib/server/auth";
import { logError } from "@/lib/server/error-log";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { errorResponse, refuseNonJson } from "@/lib/server/recs-route";
import { visitorKey } from "@/lib/server/visitor";
import { castSwapVote, VoteRefused, type VoteRefusal } from "@/lib/server/votes";

const voteRefusals: Record<VoteRefusal, ApiError> = {
  VOTER_REQUIRED: { code: "VALIDATION", message: "Couldn't tell who's voting. Reload the page and try again." },
  INVALID_VOTE: { code: "VALIDATION", message: "That vote isn't valid." },
  UNKNOWN_CARD: { code: "NOT_FOUND", message: "One of those cards isn't in the catalog anymore." },
};

/**
 * POST /api/votes: records a swipe vote, whether the replacement is a good swap for the target. Works signed out; the
 * session client goes along so the database can key a signed-in vote to the account. A Route Handler, not a Server
 * Action, because actions run one at a time and every swipe's vote would hold up Finish's Save (T068).
 */
export async function POST(request: Request): Promise<Response> {
  const refused = refuseNonJson(request);
  if (refused) return refused;
  const input = parseInput(castVoteInputSchema, await request.json().catch(() => null));
  if (!input.ok) return errorResponse(input.error);
  try {
    const db = await createAuthClient();
    const visitor = visitorKey(request.headers);
    const limited = await checkRateLimit(db, "vote", visitor);
    if (limited) return errorResponse(limited);
    return Response.json({ ok: true, data: await castSwapVote(db, input.data, visitor) } satisfies Result<VoteSummary>);
  } catch (err) {
    if (err instanceof VoteRefused) return errorResponse(voteRefusals[err.reason]);
    logError({ area: "deck.castVote", error: err, code: "UPSTREAM_UNAVAILABLE", shown: CARD_DB_UNAVAILABLE_MESSAGE });
    return errorResponse({ code: "UPSTREAM_UNAVAILABLE", message: CARD_DB_UNAVAILABLE_MESSAGE });
  }
}
