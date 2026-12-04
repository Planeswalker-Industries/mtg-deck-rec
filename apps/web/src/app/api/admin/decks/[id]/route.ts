import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { revalidateTag } from "next/cache";
import { updateAdminDeckInputSchema } from "@/lib/admin/schemas";
import { hideAdminDeck, renameAdminDeck } from "@/lib/server/admin";
import { adminErrorResponse, asDeckId, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * PATCH /api/admin/decks/{id} with `{ "hide": true }` or `{ "name": "…" }`
 *
 * Moderates one deck: makes it private or renames it, each recorded in the audit log. Answers with what changed.
 */

const NO_SUCH_DECK = { code: "NOT_FOUND", message: "No such deck." } as const;

/**
 * The homepage's showcase lists public decks by name. Expired at once rather than served stale one more time: a deck
 * is moderated because nobody else should see it as it was.
 */
const SHOWCASE_TAG = "home-showcase";
const AT_ONCE = { expire: 0 } as const;

export async function PATCH(request: Request, ctx: RouteContext<"/api/admin/decks/[id]">): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(updateAdminDeckInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);

  const id = asDeckId((await ctx.params).id);
  if (!id) return adminErrorResponse(NO_SUCH_DECK);
  try {
    if ("hide" in input.data) {
      await hideAdminDeck(session.db, id);
      revalidateTag(SHOWCASE_TAG, AT_ONCE);
      return Response.json({ ok: true, data: { id, isPublic: false } } satisfies Result<{ id: string; isPublic: boolean }>, {
        headers: { "Cache-Control": "no-store" },
      });
    }
    const name = await renameAdminDeck(session.db, id, input.data.name);
    revalidateTag(SHOWCASE_TAG, AT_ONCE);
    return Response.json({ ok: true, data: { id, name } } satisfies Result<{ id: string; name: string }>, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
