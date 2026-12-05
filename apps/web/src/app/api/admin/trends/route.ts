import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { getAdminTrendsInputSchema } from "@/lib/admin/schemas";
import type { AdminTrends } from "@/lib/admin/types";
import { getAdminTrends } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/trends?days=30&mode=add
 *
 * The site's numbers per UTC day over the last `days` (at most 90), oldest first, and a journey → suggestion taken →
 * deck saved funnel over the same window. `mode` narrows the suggestion counts to one kind of list.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const params = new URL(request.url).searchParams;
  const days = params.get("days");
  const mode = params.get("mode");
  const input = parseInput(getAdminTrendsInputSchema, { ...(days ? { days: Number(days) } : {}), ...(mode ? { mode } : {}) });
  if (!input.ok) return adminErrorResponse(input.error);

  try {
    const data = await getAdminTrends(session.db, input.data);
    return Response.json({ ok: true, data } satisfies Result<AdminTrends>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
