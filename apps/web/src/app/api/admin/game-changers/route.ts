import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { revalidateTag } from "next/cache";
import { setAdminGameChangerInputSchema } from "@/lib/admin/schemas";
import type { AdminGameChangerList } from "@/lib/admin/types";
import { GAME_CHANGERS_AREA, getAdminGameChangers, setAdminGameChanger } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/game-changers
 *   Our Game Changer list by category, with card summaries, and the cards Scryfall flags that it leaves out.
 *
 * PUT /api/admin/game-changers with `{ cardId, category }`
 *   Puts the card on the list in that category, moves it, or (category null) takes it off. The database applies the
 *   list to `cards.game_changer` in the same transaction and writes the audit row. Answers with whether it changed.
 *
 * Never cached: it shows who changed what, and an edit must read back at once.
 */

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * What a Game Changer edit changes beyond the bracket checks: cached swap pools (`recs`) leave Game Changers out at
 * brackets 1 and 2, and card pages (`catalog`) show the flag. "max" serves each stale page once while the new one
 * renders, the same as after a sync.
 */
const CACHES_A_GAME_CHANGER_FEEDS = ["recs", "catalog"] as const;

export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);
  try {
    const data = await getAdminGameChangers(session.db);
    return Response.json({ ok: true, data } satisfies Result<AdminGameChangerList>, { headers: NO_STORE });
  } catch (err) {
    return adminErrorResponse(err, GAME_CHANGERS_AREA);
  }
}

export async function PUT(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(setAdminGameChangerInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);
  try {
    const changed = await setAdminGameChanger(session.db, input.data);
    if (changed) for (const tag of CACHES_A_GAME_CHANGER_FEEDS) revalidateTag(tag, "max");
    return Response.json({ ok: true, data: { changed } } satisfies Result<{ changed: boolean }>, { headers: NO_STORE });
  } catch (err) {
    return adminErrorResponse(err, GAME_CHANGERS_AREA);
  }
}
