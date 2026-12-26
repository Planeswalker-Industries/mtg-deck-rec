import type { BuyPress } from "@mtg/core/contract";
import { MISSING_FUNCTION } from "./steps";
import type { AdminClient } from "./supabase-admin";

/**
 * Adds one to today's count for a followed store link (`record_buy_press`, service_role's alone). The database is given
 * whether someone is signed in and never who.
 */
export async function recordBuyPress(db: AdminClient, { placement, store }: BuyPress, signedIn: boolean): Promise<void> {
  const { error } = await db.rpc("record_buy_press", { p_placement: placement, p_store: store, p_signed_in: signedIn });
  // This app deployed before its migration, as previews are: there is nowhere to count yet, and nothing is wrong.
  if (error?.code === MISSING_FUNCTION) return;
  if (error) throw error;
}
