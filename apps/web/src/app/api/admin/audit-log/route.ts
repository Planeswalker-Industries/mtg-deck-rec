import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { listAdminAuditLogInputSchema } from "@/lib/admin/schemas";
import type { AdminAuditPage } from "@/lib/admin/types";
import { listAdminAuditLog } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/audit-log?action=admin.&userId=<uuid>&before=<id>&limit=50
 *
 * The audit log, newest first: every admin action and every look at a player's data, and the sources that switched
 * themselves off. `action` ending in a dot is a family; `userId` matches the account that acted or was acted on.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const params = new URL(request.url).searchParams;
  const action = params.get("action");
  const userId = params.get("userId");
  const before = params.get("before");
  const limit = params.get("limit");
  const input = parseInput(listAdminAuditLogInputSchema, {
    ...(action ? { action } : {}),
    ...(userId ? { userId } : {}),
    ...(before ? { before: Number(before) } : {}),
    ...(limit ? { limit: Number(limit) } : {}),
  });
  if (!input.ok) return adminErrorResponse(input.error);

  try {
    const data = await listAdminAuditLog(session.db, input.data);
    return Response.json({ ok: true, data } satisfies Result<AdminAuditPage>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
