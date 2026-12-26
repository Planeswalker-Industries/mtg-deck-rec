import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { enableSourceInputSchema } from "@/lib/admin/schemas";
import { enableAdminSource } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * POST /api/admin/sources/enable { source }
 *
 * Switches a source that refused us back on, by clearing its reason. Nothing runs because of it: the worker's schedule
 * decides that. `changed` is false when the source was on already.
 */
export async function POST(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(enableSourceInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);

  try {
    const changed = await enableAdminSource(session.db, input.data.source);
    return Response.json({ ok: true, data: { changed } } satisfies Result<{ changed: boolean }>, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
