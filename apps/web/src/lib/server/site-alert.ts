import { cacheLife, cacheTag } from "next/cache";
import { parseSiteAlert, type SiteAlert } from "@/lib/site-alert";
import { logError } from "./error-log";
import { createPublicClient } from "./supabase";

/** Expired by the admin route the moment an admin sets or clears the alert, so the next page load shows the change. */
export const SITE_ALERT_TAG = "site-alert";

type RpcClient = Pick<ReturnType<typeof createPublicClient>, "rpc">;

/** The alert as stored, or null for none. Never throws: a failed read is logged and shows no alert. */
export async function loadSiteAlert(db: RpcClient): Promise<SiteAlert | null> {
  const { data, error } = await db.rpc("get_public_config", { p_key: "site_alert" });
  if (error) {
    logError({ area: "siteAlert.read", error, code: error.code, level: "warning" });
    return null;
  }
  return parseSiteAlert(data);
}

/**
 * The alert every page renders under the header. Cached for hours as well as tagged: the tag is what makes a change
 * show at once, the lifetime only bounds how long a missed expiry (or a read that failed) could last. A missing
 * configuration (CI's mock build) is no alert.
 */
export async function getSiteAlert(): Promise<SiteAlert | null> {
  "use cache";
  cacheLife("hours");
  cacheTag(SITE_ALERT_TAG);
  let db: RpcClient;
  try {
    db = createPublicClient();
  } catch {
    return null;
  }
  return loadSiteAlert(db);
}
