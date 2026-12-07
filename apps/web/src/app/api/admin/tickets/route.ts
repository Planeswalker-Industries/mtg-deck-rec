import type { Result } from "@mtg/core/contract";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";
import type { AdminTicketBoard } from "@/lib/admin/types";
import { getTicketBoard } from "@/lib/server/tickets";

/**
 * GET /api/admin/tickets
 *
 * The project's open and closed tickets (docs/tasks_open.md, docs/tasks_closed.md) for the Tickets screen and the
 * menu's count: live from `develop` on Vercel, this deploy's copy when GitHub doesn't answer. The repo is public, so nothing here is secret; it sits behind the admin check because the screen does.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);
  try {
    return Response.json({ ok: true, data: await getTicketBoard() } satisfies Result<AdminTicketBoard>, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
