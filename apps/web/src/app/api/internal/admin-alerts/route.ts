import { createHash, timingSafeEqual } from "node:crypto";
import { dispatchAdminAlerts } from "@/lib/server/admin-alerts";
import { logError } from "@/lib/server/error-log";

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * POST /api/internal/admin-alerts, with `Authorization: Bearer <REVALIDATE_SECRET>`: the worker asks for the admins'
 * alerts to go out, a few minutes apart, with the same secret it refreshes caches with. Answers what was sent.
 */
export async function POST(request: Request): Promise<Response> {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret) return Response.json({ ok: false, error: "Alerts aren't configured." }, { status: 503 });
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!timingSafeEqual(digest(token), digest(secret))) {
    return Response.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }

  try {
    return Response.json({ ok: true, data: await dispatchAdminAlerts() });
  } catch (error) {
    logError({ area: "adminAlerts.dispatch", error, context: { caller: "worker" } });
    return Response.json({ ok: false, error: "Sending the alerts failed." }, { status: 500 });
  }
}
