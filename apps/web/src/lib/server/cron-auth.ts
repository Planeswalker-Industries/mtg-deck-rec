/**
 * Who may call a cron route (`/api/cron/*`, scheduled in vercel.json).
 *
 * **Authorization is `CRON_SECRET`, never a header Vercel happens to set.** Vercel sends
 * `Authorization: Bearer $CRON_SECRET` on every cron invocation when that variable is set on the project, and that
 * bearer is the only thing a cron route trusts. `x-vercel-cron-schedule` and the `vercel-cron` user agent are ordinary
 * inbound request headers that any caller can type, so treating them as proof of origin would leave an open endpoint.
 * Unset means nobody is authorized, not an open door, the same stance as `/api/internal/revalidate`.
 *
 * The deck crawls are not started from here: the worker starts them through the search API (apps/worker `serve`).
 */
import { timingSafeEqual } from "node:crypto";

/** Constant-time compare of two secrets of unknown length. */
function secretsMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  // timingSafeEqual throws on a length mismatch, which would itself leak the length.
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function isAuthorizedCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  return secretsMatch(header.slice("Bearer ".length).trim(), secret);
}
