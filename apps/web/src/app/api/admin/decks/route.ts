import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { listAdminDecksInputSchema } from "@/lib/admin/schemas";
import type { AdminDeckPage } from "@/lib/admin/types";
import { listAdminDecks } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/decks?search=<text>&visibility=all&sort=updated_at&order=DESC&offset=0&limit=50
 *
 * Players' saved decks. `search` matches a deck's name, its code or id, or its owner's address. Public decks unless
 * `visibility` asks for private ones, which the database records in the audit log.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const params = new URL(request.url).searchParams;
  const search = params.get("search")?.trim();
  const visibility = params.get("visibility");
  const sort = params.get("sort");
  const offset = params.get("offset");
  const limit = params.get("limit");
  const input = parseInput(listAdminDecksInputSchema, {
    ...(search ? { search } : {}),
    ...(visibility ? { visibility } : {}),
    ...(sort ? { sort } : {}),
    ascending: params.get("order")?.toUpperCase() === "ASC",
    ...(offset ? { offset: Number(offset) } : {}),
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
