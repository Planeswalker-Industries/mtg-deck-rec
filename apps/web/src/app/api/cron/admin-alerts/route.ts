import { dispatchAdminAlerts } from "@/lib/server/admin-alerts";
import { isAuthorizedCron } from "@/lib/server/crawl-cron";
import { logError } from "@/lib/server/error-log";

/**
 * The daily fallback for the admins' alerts (vercel.json). The worker asks every few minutes; this asks once a day,
 * so a worker that has stopped is itself reported ("Worker gone quiet") and the digest still goes out. Authorized by
 * CRON_SECRET only.
 */
export async function GET(request: Request): Promise<Response> {
  if (!isAuthorizedCron(request)) return Response.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  try {
    return Response.json({ ok: true, data: await dispatchAdminAlerts() });
  } catch (error) {
    logError({ area: "adminAlerts.dispatch", error, context: { caller: "cron" } });
    return Response.json({ ok: false, error: "Sending the alerts failed." }, { status: 500 });
  }
}
