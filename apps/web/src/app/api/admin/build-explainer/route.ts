import type { Result } from "@mtg/core/contract";
import type { AdminBuildExplainer } from "@/lib/admin/types";
import { getAdminBuildExplainer } from "@/lib/server/admin-build-explainer";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/build-explainer
 *
 * The live settings the "How Build works" screen explains a collection build with: the learned ranker's weights, the
 * blend, the build's counts and floors, the corpus thresholds, the role targets and the pool cap. The weights are
 * private (the repo is public): platform admins only, never cached.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);
  try {
    return Response.json({ ok: true, data: await getAdminBuildExplainer() } satisfies Result<AdminBuildExplainer>, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
