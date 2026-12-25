import type { StepCount } from "@mtg/core/contract";
import type { AdminClient } from "./supabase-admin";

/** PostgREST's code for a function the database doesn't have. */
export const MISSING_FUNCTION = "PGRST202";
/** Postgres' code for a value a check constraint refuses. */
const CHECK_VIOLATION = "23514";

/**
 * Adds one to today's count for a step (`record_step`, service_role's alone). The database is given whether someone is
 * signed in and never who.
 */
export async function recordStep(db: AdminClient, { step, fromDiscovery }: StepCount, signedIn: boolean): Promise<void> {
  const { error } = await db.rpc("record_step", { p_step: step, p_signed_in: signedIn, p_from_discovery: fromDiscovery });
  // This app deployed before its migration, as previews are: there is nowhere to count yet, and nothing is wrong.
  // Zod has already refused a step that isn't one, so a refused step is one this database doesn't know yet.
  if (error?.code === MISSING_FUNCTION || error?.code === CHECK_VIOLATION) return;
  if (error) throw error;
}
