import type { Result } from "@mtg/core/contract";
import type { AdminSyncRun } from "@/lib/admin/types";
import { listAdminLatestSyncRuns } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/sync-runs/latest
 *
 * The newest run of every job, in one answer: the admin home and the Sync runs screen show a line per job.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  try {
    const data = await listAdminLatestSyncRuns(session.db);
    return Response.json({ ok: true, data } satisfies Result<AdminSyncRun[]>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
