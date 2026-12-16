import type { Result } from "@mtg/core/contract";
import { parseInput } from "@mtg/core/schemas";
import { revalidateTag } from "next/cache";
import { setAdminSiteAlertInputSchema } from "@/lib/admin/schemas";
import { getAdminSiteAlert, SITE_ALERT_AREA, setAdminSiteAlert } from "@/lib/server/admin";
import { adminErrorResponse, beginAdminRequest } from "@/lib/server/admin-route";
import { SITE_ALERT_TAG } from "@/lib/server/site-alert";
import type { SiteAlert } from "@/lib/site-alert";

/**
 * GET /api/admin/site-alert
 *   The alert as stored now (null for none), read past the pages' cache.
 *
 * PUT /api/admin/site-alert with `{ level, text }`
 *   Sets the alert every page shows under the header, or (an empty text) clears it. Audited as admin.site_alert_set
 *   or admin.site_alert_clear. Answers with what is stored.
 */

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** Expired at once rather than served stale one more time: an outage warning or its all-clear can't wait a visit. */
const AT_ONCE = { expire: 0 } as const;

export async function GET(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);
  try {
    const data = await getAdminSiteAlert(session.db);
    return Response.json({ ok: true, data } satisfies Result<SiteAlert | null>, { headers: NO_STORE });
  } catch (err) {
    return adminErrorResponse(err, SITE_ALERT_AREA);
  }
}

export async function PUT(request: Request): Promise<Response> {
  const session = await beginAdminRequest(request);
  if ("error" in session) return adminErrorResponse(session.error);

  const input = parseInput(setAdminSiteAlertInputSchema, await request.json().catch(() => null));
  if (!input.ok) return adminErrorResponse(input.error);
  try {
    const data = await setAdminSiteAlert(session.db, input.data);
    revalidateTag(SITE_ALERT_TAG, AT_ONCE);
    return Response.json({ ok: true, data } satisfies Result<SiteAlert | null>, { headers: NO_STORE });
  } catch (err) {
    return adminErrorResponse(err, SITE_ALERT_AREA);
  }
}
