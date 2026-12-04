import type { Result } from "@mtg/core/contract";
import { openAdminCounts, type OpenAdminCounts } from "@/lib/server/feedback";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/open-counts
 *
 * How many feedback reports and error tickets are open: the badges beside the inboxes in the admin menu. The same
 * small read as the site header's badges.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const counts = (await openAdminCounts(session.db)) ?? { reports: 0, errors: 0 };
  return Response.json({ ok: true, data: counts } satisfies Result<OpenAdminCounts>, { headers: { "Cache-Control": "no-store" } });
}
