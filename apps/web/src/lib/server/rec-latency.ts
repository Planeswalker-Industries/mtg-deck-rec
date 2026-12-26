import { after } from "next/server";
import { logError } from "./error-log";
import { MISSING_FUNCTION } from "./steps";
import { createAdminClient, type AdminClient } from "./supabase-admin";

/**
 * How one try of a recommendation request ended. "retried": it failed and the browser tries again. "gaveUp": it was the
 * last try, so the player got an error.
 */
export type RecOutcome = "answered" | "retried" | "gaveUp";

/**
 * Records how long one POST /api/recs/* took and how it ended, into the hourly histogram the admin area reads
 * (`record_rec_latency`). After the response, so the visitor never waits on it, and never throws: a lost sample is not worth a failure. A
 * sample that couldn't be written opens a warning ticket (throttled like every warning), so an empty Health screen
 * means no requests rather than a broken recorder.
 * Outside a request (a script) there is no `after`, and nothing is recorded.
 */
export function recordRecLatency(route: string, ms: number, outcome: RecOutcome): void {
  try {
    after(async () => {
      // A timing sample is best effort: the request it measured already succeeded or failed on its own.
      try {
        const error = await writeRecLatency(createAdminClient(), route, ms, outcome);
        if (error) failed(new Error(error.message), error.code, route);
      } catch (error) {
        failed(error, undefined, route);
      }
    });
  } catch {
    // Not in a request: nothing to time.
  }
}

/** Writes one sample. Returns the database's error, or null when it took it. */
export async function writeRecLatency(
  db: AdminClient,
  route: string,
  ms: number,
  outcome: RecOutcome,
): Promise<{ message: string; code: string } | null> {
  const sample = { p_route: route, p_ms: Math.round(ms), p_ok: outcome === "answered" };
  // p_gave_up goes only with a last try that failed, so every other sample suits a database without its migration.
  const { error } = await db.rpc("record_rec_latency", outcome === "gaveUp" ? { ...sample, p_gave_up: true } : sample);
  if (outcome !== "gaveUp" || error?.code !== MISSING_FUNCTION) return error;
  // This app deployed before that migration: the failure still counts, as one of unknown end.
  return (await db.rpc("record_rec_latency", sample)).error;
}

function failed(error: unknown, code: string | undefined, route: string): void {
  logError({ area: "recs.latency", level: "warning", error, ...(code ? { code } : {}), context: { route } });
}
