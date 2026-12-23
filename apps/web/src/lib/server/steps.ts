import type { StepCount } from "@mtg/core/contract";
import type { AdminClient } from "./supabase-admin";

/**
 * Adds one to today's count for a step (`record_step`, service_role's alone). The database is given whether someone is
 * signed in and never who.
 */
export async function recordStep(db: AdminClient, { step, fromDiscovery }: StepCount, signedIn: boolean): Promise<void> {
  const { error } = await db.rpc("record_step", { p_step: step, p_signed_in: signedIn, p_from_discovery: fromDiscovery });
  if (error) throw error;
}
