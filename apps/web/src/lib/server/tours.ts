import type { TourPreferences } from "@mtg/core/contract";
import type { createAuthClient } from "./auth";

type AuthClient = Awaited<ReturnType<typeof createAuthClient>>;

// The tutorials kept with an account (v58): `profiles.tours_seen` and `tours_on`, read from the player's own row.

/** The signed-in player's seen tours and Tutorials switch. */
export async function accountTours(db: AuthClient, userId: string): Promise<TourPreferences> {
  const { data, error } = await db.from("profiles").select("tours_seen, tours_on").eq("id", userId).maybeSingle();
  if (error) throw new Error(`Loading your tutorials failed: ${error.message}`);
  if (!data) throw new Error("Loading your tutorials failed: the account has no profile");
  return { account: userId, seen: data.tours_seen, on: data.tours_on };
}

export async function addAccountToursSeen(db: AuthClient, ids: string[]): Promise<void> {
  const { error } = await db.rpc("add_my_tours_seen", { p_ids: ids });
  if (error) throw new Error(`Saving your tutorials failed: ${error.message}`);
}

export async function setAccountToursOn(db: AuthClient, on: boolean): Promise<void> {
  const { error } = await db.rpc("set_my_tours_on", { p_on: on });
  if (error) throw new Error(`Saving the Tutorials switch failed: ${error.message}`);
}
