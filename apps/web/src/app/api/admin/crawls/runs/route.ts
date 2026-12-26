import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { adminCrawlRunsInputSchema } from "@/lib/admin/schemas";
import type { AdminCrawlRun } from "@/lib/admin/types";
import { listAdminCrawlRuns } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/crawls/runs?days=7
 *
 * The deck crawls' runs, for the worker's timeline: a crawl records in a table of its own, apart from the sync runs.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const days = new URL(request.url).searchParams.get("days");
  const input = parseInput(adminCrawlRunsInputSchema, days ? { days: Number(days) } : {});
  if (!input.ok) return adminErrorResponse(input.error);

  try {
    const data = await listAdminCrawlRuns(session.db, input.data.days);
    return Response.json({ ok: true, data } satisfies Result<AdminCrawlRun[]>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
