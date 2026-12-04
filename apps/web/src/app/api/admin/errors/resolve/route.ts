import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { resolveAdminErrorTicketsInputSchema } from "@/lib/admin/schemas";
import { resolveAdminErrorTickets } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * POST /api/admin/errors/resolve with `{ "ids": [1, 2, 3] }`
 *
 * Resolves the open tickets among `ids` (at most 200) at once, each recorded in the audit log. Answers with how many it
 * resolved: a ticket already resolved is skipped.
 */
export async function POST(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(resolveAdminErrorTicketsInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);

  try {
    const resolved = await resolveAdminErrorTickets(session.db, input.data.ids);
    return Response.json({ ok: true, data: { resolved } } satisfies Result<{ resolved: number }>, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
