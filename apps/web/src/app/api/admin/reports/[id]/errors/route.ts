import type { Result } from "@mtg/core/contract";
import type { AdminReportErrorTicket } from "@/lib/admin/types";
import { getAdminReportErrorTickets } from "@/lib/server/admin";
import { adminErrorResponse, asRunId, beginAdminRequest } from "@/lib/server/admin-route";

const NO_SUCH_REPORT = { code: "NOT_FOUND", message: "No such report." } as const;

/**
 * GET /api/admin/reports/:id/errors
 *
 * The error tickets around one report: an event on the report's page, or from its sender, from an hour before it to
 * a few minutes after. Newest first.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/admin/reports/[id]/errors">): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  // Report ids are positive integers, like sync run ids.
  const id = asRunId((await ctx.params).id);
  if (id === null) return adminErrorResponse(NO_SUCH_REPORT);
  try {
    const data = await getAdminReportErrorTickets(session.db, id);
    return Response.json({ ok: true, data } satisfies Result<AdminReportErrorTicket[]>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
