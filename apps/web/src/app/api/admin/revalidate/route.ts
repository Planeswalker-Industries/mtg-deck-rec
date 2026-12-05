import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { revalidatePath } from "next/cache";
import { revalidateAdminPathInputSchema } from "@/lib/admin/schemas";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * POST /api/admin/revalidate with `{ "path": "/commander/atraxa-praetors-voice" }`
 *
 * Marks one page's cached render stale, for a page that shows something old (a report about it, say): the next visit
 * renders it afresh. Only that page: data cached under shared tags stays as it is for other pages, and the worker's
 * own refresh (/api/internal/revalidate) still renews those tags when it writes new data.
 */
export async function POST(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(revalidateAdminPathInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);

  revalidatePath(input.data.path);
  return Response.json({ ok: true, data: { path: input.data.path } } satisfies Result<{ path: string }>, {
    headers: { "Cache-Control": "no-store" },
  });
}
