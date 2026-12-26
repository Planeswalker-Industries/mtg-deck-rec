import type { Result } from "@mtg/core/contract";
import type { AdminCrawlSource } from "@/lib/admin/types";
import { listAdminCrawlSources } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";

/**
 * GET /api/admin/crawls/sources
 *
 * The state of each crawl source, for the admin Overview and the Deck sources screen. Apart from the decks
 * (`/api/admin/crawls`), so a search or "More decks" doesn't read the sources again.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  try {
    const sources = await listAdminCrawlSources(session.db);
    return Response.json({ ok: true, data: { sources } } satisfies Result<{ sources: AdminCrawlSource[] }>, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
