import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { setTopdeckCountedInputSchema } from "@/lib/admin/schemas";
import type { AdminTopdeckOverview } from "@/lib/admin/types";
import { getAdminTopdeckOverview, setAdminTopdeckCounted } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * GET /api/admin/topdeck
 *
 * The admin home's TopDeck panel: tournaments and decks held, how many reached the corpus, the last fetch, and whether
 * recommendations count them.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  try {
    const overview = await getAdminTopdeckOverview(session.db);
    return Response.json({ ok: true, data: overview } satisfies Result<AdminTopdeckOverview>, { headers: NO_STORE });
  } catch (err) {
    return adminErrorResponse(err);
  }
}

/**
 * POST /api/admin/topdeck { counted }
 *
 * The switch: whether recommendations count TopDeck's decks. Off by default; the change reaches recommendations at
 * the worker's next collation pass. Answers with the panel's numbers after it.
 */
export async function POST(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(setTopdeckCountedInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);

  try {
    const overview = await setAdminTopdeckCounted(session.db, input.data.counted);
    return Response.json({ ok: true, data: overview } satisfies Result<AdminTopdeckOverview>, { headers: NO_STORE });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
