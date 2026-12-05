import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { deleteAdminUserInputSchema, updateAdminUserInputSchema } from "@/lib/admin/schemas";
import type { AdminUser } from "@/lib/admin/types";
import { deleteAdminUser, getAdminUser, updateAdminUser } from "@/lib/server/admin";
import { adminErrorResponse, asUserId, beginAdminRequest } from "@/lib/server/admin-route";

/** One account: read it, change it, or delete it. All three answer with the account as it stands afterwards. */

const NO_SUCH_USER = { code: "NOT_FOUND", message: "No such user." } as const;
const NOT_CONFIRMED = { code: "VALIDATION", message: "Type the account's email exactly as shown to confirm." } as const;

/** What the admin types to confirm a delete: the account's email, or its id when it has none. Case doesn't matter. */
const confirmationOf = (user: AdminUser) => (user.email ?? user.id).toLowerCase();

export async function GET(request: Request, ctx: RouteContext<"/api/admin/users/[id]">): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const id = asUserId((await ctx.params).id);
  if (!id) return adminErrorResponse(NO_SUCH_USER);
  try {
    const user = await getAdminUser(session.db, id);
    if (!user) return adminErrorResponse(NO_SUCH_USER);
    return Response.json({ ok: true, data: user } satisfies Result<AdminUser>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}

export async function PATCH(request: Request, ctx: RouteContext<"/api/admin/users/[id]">): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(updateAdminUserInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);

  const id = asUserId((await ctx.params).id);
  if (!id) return adminErrorResponse(NO_SUCH_USER);
  try {
    await updateAdminUser(session.db, id, input.data);
    const user = await getAdminUser(session.db, id);
    if (!user) return adminErrorResponse(NO_SUCH_USER);
    return Response.json({ ok: true, data: user } satisfies Result<AdminUser>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}

/**
 * DELETE with `{ "confirm": "<the account's email>" }`: deletes the account for good. The confirmation is checked here
 * as well as on the page, so no caller deletes an account without naming it.
 */
export async function DELETE(request: Request, ctx: RouteContext<"/api/admin/users/[id]">): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(deleteAdminUserInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);

  const id = asUserId((await ctx.params).id);
  if (!id) return adminErrorResponse(NO_SUCH_USER);
  try {
    // Read first: the confirmation is checked against the account as stored, and once it is gone there is nothing
    // left to answer with.
    const user = await getAdminUser(session.db, id);
    if (!user) return adminErrorResponse(NO_SUCH_USER);
    if (input.data.confirm.toLowerCase() !== confirmationOf(user)) return adminErrorResponse(NOT_CONFIRMED);
    await deleteAdminUser(session.db, id);
    return Response.json({ ok: true, data: user } satisfies Result<AdminUser>, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
