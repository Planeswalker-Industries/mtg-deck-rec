import type { Result } from "@mtg/core/contract";
import type { AdminBuilderWeek } from "@/lib/admin/types";
import { getAdminWeeklyBuilders } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/weekly-builders
 *
 * Signed-in accounts that worked on a deck in each of the last weeks, and how many of them had done so on an earlier day.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  try {
    const data = await getAdminWeeklyBuilders(session.db);
    return Response.json({ ok: true, data } satisfies Result<AdminBuilderWeek[]>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
