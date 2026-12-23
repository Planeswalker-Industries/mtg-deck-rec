import { discoverInputSchema } from "@mtg/core/schemas";
import { getDiscover } from "@/lib/server/discover";
import { handleOwnedRequest } from "@/lib/server/recs-route";

const NO_COLLECTION = { owned: new Map<number, number>(), builtDecks: [] };

export function POST(request: Request): Promise<Response> {
  return handleOwnedRequest(
    request,
    discoverInputSchema,
    (db, _input, collection) => getDiscover(db, collection ?? NO_COLLECTION),
    "Couldn't look through your collection. Try again in a moment.",
    {
      bucket: "discover",
      budgetFirst: true,
      ownershipOf: (input) => input.ownership,
      facts: ({ ownership }) => ({ ownedCards: ownership.kind === "session" ? ownership.ownedCardIds.length : 0 }),
    },
  );
}
