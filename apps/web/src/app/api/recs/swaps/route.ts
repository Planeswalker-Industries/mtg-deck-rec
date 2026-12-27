import { swapPairsInputSchema } from "@mtg/core/schemas";
import { cachedOpenPools } from "@/lib/server/recs-cache";
import { handleRecsRequest } from "@/lib/server/recs-route";
import { getSwapPairs } from "@/lib/server/swap-pairs";

export function POST(request: Request): Promise<Response> {
  return handleRecsRequest(
    request,
    swapPairsInputSchema,
    (db, { context, purpose, swapped }, collection) =>
      getSwapPairs(db, { context, collection, purpose, swapped, openPools: cachedOpenPools }),
    "Couldn't load replacements. Try again in a moment.",
  );
}
