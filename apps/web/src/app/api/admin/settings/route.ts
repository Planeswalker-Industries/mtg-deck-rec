import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { updateAdminSettingInputSchema } from "@/lib/admin/schemas";
import type { AdminSetting } from "@/lib/admin/settings";
import { getAdminSettings, setAdminSetting } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/settings
 *   Every setting the Settings screen edits, with its value.
 *
 * PUT /api/admin/settings with `{ key, value, expected }`
 *   Saves one: the value must pass the setting's schema and keep the stored value's shape, and `expected` must still
 *   be what is stored. Audited as `admin.settings`. Answers with the row's new updated_at.
 *
 * The values hold the scoring weights, which are private (the repo is public): this answers platform admins only and
 * is never cached.
 */

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);
  try {
    return Response.json({ ok: true, data: await getAdminSettings(session.db) } satisfies Result<AdminSetting[]>, { headers: NO_STORE });
  } catch (err) {
    return adminErrorResponse(err);
  }
}

export async function PUT(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(updateAdminSettingInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);
  try {
    const updatedAt = await setAdminSetting(session.db, input.data);
    return Response.json({ ok: true, data: { key: input.data.key, updatedAt } } satisfies Result<{ key: string; updatedAt: string }>, {
      headers: NO_STORE,
    });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
