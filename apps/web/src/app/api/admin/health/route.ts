import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { getAdminHealthInputSchema } from "@/lib/admin/schemas";
import type { AdminServiceHealth } from "@/lib/admin/types";
import { getAdminServiceHealth } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";
import { getSearchIndex } from "@/lib/server/search-index";

/**
 * GET /api/admin/health?hours=24
 *
 * The search index as the worker last recorded it beside the catalog, the queue still to index, the reads that fell
 * back to Postgres, recommendation latency per route over `hours`, and the search API's readiness asked just now.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const hours = new URL(request.url).searchParams.get("hours");
  const input = parseInput(getAdminHealthInputSchema, hours ? { hours: Number(hours) } : {});
  if (!input.ok) return adminErrorResponse(input.error);

  try {
    const [health, searchApi] = await Promise.all([getAdminServiceHealth(session.db, input.data.hours), pingSearchApi()]);
    return Response.json({ ok: true, data: { ...health, searchApi } } satisfies Result<AdminServiceHealth>, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return adminErrorResponse(err);
  }
}

/** Asks the search API whether Typesense answers, timed. A failure is the answer, not an error of this route. */
async function pingSearchApi(): Promise<AdminServiceHealth["searchApi"]> {
  const index = getSearchIndex();
  if (!index) return { configured: false, ok: false, ms: null };
  const started = performance.now();
  try {
    const ok = await index.health();
    return { configured: true, ok, ms: Math.round(performance.now() - started) };
  } catch {
    return { configured: true, ok: false, ms: Math.round(performance.now() - started) };
  }
}
