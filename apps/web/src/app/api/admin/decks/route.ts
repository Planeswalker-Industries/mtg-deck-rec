import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { listAdminDecksInputSchema } from "@/lib/admin/schemas";
import type { AdminDeckPage } from "@/lib/admin/types";
import { listAdminDecks } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/decks?search=<text>&beforeUpdated=<iso>&beforeId=<uuid>&limit=25
 *
 * Public decks, newest edit first, for moderation. `search` matches a deck's name, its code or its owner's address.
 * Private decks are not listed: nobody but their owner sees them.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const params = new URL(request.url).searchParams;
  const search = params.get("search")?.trim();
  const beforeUpdated = params.get("beforeUpdated");
  const beforeId = params.get("beforeId");
  const limit = params.get("limit");
  const input = parseInput(listAdminDecksInputSchema, {
    ...(search ? { search } : {}),
    ...(beforeUpdated ? { beforeUpdated } : {}),
    ...(beforeId ? { beforeId } : {}),
    ...(limit ? { limit: Number(limit) } : {}),
  });
  if (!input.ok) return adminErrorResponse(input.error);

  try {
    const data = await listAdminDecks(session.db, input.data);
    return Response.json({ ok: true, data } satisfies Result<AdminDeckPage>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
