import type { Result } from "@mtg/core/contract";
import type { TicketBoard } from "@mtg/core/tickets";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";
import { getTicketBoard } from "@/lib/server/tickets";

/**
 * GET /api/admin/tickets
 *
 * The project's open and closed tickets (docs/tasks_open.md, docs/tasks_closed.md) for the Tickets screen and the
 * menu's count. The repo is public, so nothing here is secret; it sits behind the admin check because the screen does.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);
  try {
    return Response.json({ ok: true, data: await getTicketBoard() } satisfies Result<TicketBoard>, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
