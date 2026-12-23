import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { getAdminStepsInputSchema } from "@/lib/admin/schemas";
import type { AdminStepCounts } from "@/lib/admin/types";
import { getAdminStepCounts } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/steps?days=30
 *
 * Sessions that reached each step from a collection to a saved deck, per UTC day over the last `days` (at most 90),
 * and the return figures over the last 90.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const days = new URL(request.url).searchParams.get("days");
  const input = parseInput(getAdminStepsInputSchema, days ? { days: Number(days) } : {});
  if (!input.ok) return adminErrorResponse(input.error);

  try {
    const data = await getAdminStepCounts(session.db, input.data);
    return Response.json({ ok: true, data } satisfies Result<AdminStepCounts>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
