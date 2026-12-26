import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { getAdminStepsInputSchema } from "@/lib/admin/schemas";
import type { AdminBuyCounts } from "@/lib/admin/types";
import { getAdminBuyCounts } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/buy-presses?days=30
 *
 * Sessions that followed a store link over the last `days` (at most 90), per UTC day, part of the site and store. It
 * takes the same window as /api/admin/steps, which the Overview reads it beside.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const days = new URL(request.url).searchParams.get("days");
  const input = parseInput(getAdminStepsInputSchema, days ? { days: Number(days) } : {});
  if (!input.ok) return adminErrorResponse(input.error);

  try {
    const data = await getAdminBuyCounts(session.db, input.data);
    return Response.json({ ok: true, data } satisfies Result<AdminBuyCounts>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
