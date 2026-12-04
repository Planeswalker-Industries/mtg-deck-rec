import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { muteAdminErrorsInputSchema } from "@/lib/admin/schemas";
import type { AdminErrorTriage } from "@/lib/admin/types";
import { getAdminErrorTriage, muteAdminErrors, unmuteAdminErrors } from "@/lib/server/admin";
import { adminErrorResponse, asRunId, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * /api/admin/errors/mutes: the areas with open tickets and the mutes (GET), a new mute (POST `{ area, code? }`), or a
 * mute lifted (DELETE `?id=`). A muted area or code keeps recording, but doesn't alert or count in the badge. Every
 * answer is the triage as it stands afterwards.
 */

const NO_SUCH_MUTE = { code: "NOT_FOUND", message: "No such mute." } as const;
const NO_STORE = { "Cache-Control": "no-store" } as const;

async function triage(db: Parameters<typeof getAdminErrorTriage>[0]): Promise<Response> {
  const data = await getAdminErrorTriage(db);
  return Response.json({ ok: true, data } satisfies Result<AdminErrorTriage>, { headers: NO_STORE });
}

export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);
  try {
    return await triage(session.db);
  } catch (err) {
    return adminErrorResponse(err);
  }
}

export async function POST(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(muteAdminErrorsInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);
  try {
    await muteAdminErrors(session.db, input.data.area, input.data.code);
    return await triage(session.db);
  } catch (err) {
    return adminErrorResponse(err);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  // Mute ids are positive integers, like ticket ids.
  const id = asRunId(new URL(request.url).searchParams.get("id") ?? "");
  if (id === null) return adminErrorResponse(NO_SUCH_MUTE);
  try {
    await unmuteAdminErrors(session.db, id);
    return await triage(session.db);
  } catch (err) {
    return adminErrorResponse(err);
  }
}
