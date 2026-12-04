import { after } from "next/server";
import { createAdminClient } from "./supabase-admin";

/**
 * Records how long one POST /api/recs/* took, into the hourly histogram the admin area reads (`record_rec_latency`).
 * After the response, so the visitor never waits on it, and never throws: a lost sample is not worth a failure.
 * Outside a request (a script) there is no `after`, and nothing is recorded.
 */
export function recordRecLatency(route: string, ms: number, ok: boolean): void {
  try {
    after(async () => {
      try {
        await createAdminClient().rpc("record_rec_latency", { p_route: route, p_ms: Math.round(ms), p_ok: ok });
      } catch {
        // A timing sample is best effort: the request it measured already succeeded or failed on its own.
      }
    });
  } catch {
    // Not in a request: nothing to time.
  }
}
