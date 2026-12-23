"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import type { AffiliatePreference, ApiError, Result, TourPreferences } from "@mtg/core/contract";
import { addToursSeenInputSchema, parseInput, setAffiliatePreferredInputSchema, setToursOnInputSchema } from "@mtg/core/schemas";
import { DELETE_CONFIRMATION } from "@/lib/account";
import { createAuthClient } from "@/lib/server/auth";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { createPublicClient } from "@/lib/server/supabase";
import { visitorKey } from "@/lib/server/visitor";
import { logError } from "@/lib/server/error-log";
import { accountAffiliatePreferred, setAccountAffiliatePreferred } from "@/lib/server/store-prices";
import { accountTours, addAccountToursSeen, setAccountToursOn } from "@/lib/server/tours";

const failure = (code: ApiError["code"], message: string): Result<never> => ({ ok: false, error: { code, message } });

/**
 * Deletes the signed-in visitor's account and everything that belongs to it, then clears their session cookies.
 * `delete_my_account` acts on auth.uid() only, so this can never reach anyone else's account.
 */
export async function deleteAccountAction(input: { confirmation: string }): Promise<Result<null>> {
  const typed = typeof input?.confirmation === "string" ? input.confirmation.trim().toLowerCase() : "";
  if (typed !== DELETE_CONFIRMATION) return failure("VALIDATION", `Type "${DELETE_CONFIRMATION}" to confirm.`);
  try {
    const blocked = await checkRateLimit(createPublicClient(), "auth", visitorKey(await headers()));
    if (blocked) return { ok: false, error: blocked };

    const supabase = await createAuthClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return failure("UNAUTHENTICATED", "Sign in to delete your account.");

    const { error } = await supabase.rpc("delete_my_account");
    if (error) {
      logError({ area: "account.delete", error, level: error.code === "23514" ? "warning" : "error" });
      // check_violation carries a message written for the visitor (the last platform admin is refused).
      return error.code === "23514"
        ? failure("FORBIDDEN", error.message)
        : failure("UPSTREAM_UNAVAILABLE", "Couldn't delete your account. Nothing was removed; try again in a moment.");
    }

    // The account is gone, so there is no session left to revoke on the server: only the cookies need clearing.
    await supabase.auth.signOut({ scope: "local" });
    // Their decks were public by default; drop the cached list so a deleted deck stops appearing.
    revalidatePath("/decks");
    return { ok: true, data: null };
  } catch (err) {
    logError({ area: "account.delete", error: err, code: "UPSTREAM_UNAVAILABLE" });
    return failure("UPSTREAM_UNAVAILABLE", "Couldn't delete your account. Try again in a moment.");
  }
}

/** The Buy dropdown's store for this visitor (v55). Signed out costs no database call: the browser keeps their pick. */
export async function getMyAffiliatePreferredAction(): Promise<Result<AffiliatePreference>> {
  try {
    const db = await createAuthClient();
    const { data } = await db.auth.getClaims();
    if (!data?.claims?.sub) return { ok: true, data: { signedIn: false, store: null } };
    const blocked = await checkRateLimit(createPublicClient(), "collection", visitorKey(await headers()));
    if (blocked) return { ok: false, error: blocked };
    return { ok: true, data: { signedIn: true, store: await accountAffiliatePreferred(db) } };
  } catch (err) {
    logError({ area: "account.affiliatePreferred", error: err, code: "UPSTREAM_UNAVAILABLE" });
    return failure("UPSTREAM_UNAVAILABLE", "Couldn't load the store you picked. Try again in a moment.");
  }
}

/** Remembers the store the signed-in visitor picked in the Buy dropdown (v55). */
export async function setMyAffiliatePreferredAction(input: unknown): Promise<Result<null>> {
  const parsed = parseInput(setAffiliatePreferredInputSchema, input);
  if (!parsed.ok) return parsed;
  try {
    const blocked = await checkRateLimit(createPublicClient(), "collection", visitorKey(await headers()));
    if (blocked) return { ok: false, error: blocked };
    const db = await createAuthClient();
    const { data } = await db.auth.getClaims();
    if (!data?.claims?.sub) return failure("UNAUTHENTICATED", "Sign in to remember your store.");
    await setAccountAffiliatePreferred(db, parsed.data.store);
    return { ok: true, data: null };
  } catch (err) {
    logError({ area: "account.setAffiliatePreferred", error: err, code: "UPSTREAM_UNAVAILABLE" });
    return failure("UPSTREAM_UNAVAILABLE", "Couldn't save the store you picked. Try again in a moment.");
  }
}

/**
 * The tutorials the visitor has seen and their Tutorials switch (v58). Signed out it costs one session read: no rate
 * limit, no query.
 */
export async function getMyToursAction(): Promise<Result<TourPreferences>> {
  try {
    const db = await createAuthClient();
    const { data } = await db.auth.getClaims();
    const userId = data?.claims?.sub;
    if (!userId) return { ok: true, data: { account: null, seen: [], on: null } };
    const blocked = await checkRateLimit(createPublicClient(), "collection", visitorKey(await headers()));
    if (blocked) return { ok: false, error: blocked };
    return { ok: true, data: await accountTours(db, userId) };
  } catch (err) {
    logError({ area: "account.tours", error: err, code: "UPSTREAM_UNAVAILABLE" });
    return failure("UPSTREAM_UNAVAILABLE", "Couldn't load your tutorials. Try again in a moment.");
  }
}

/** Runs a write to the signed-in visitor's tutorials, behind the rate limit. */
async function writeTours(area: string, write: (db: Awaited<ReturnType<typeof createAuthClient>>) => Promise<void>): Promise<Result<null>> {
  try {
    const blocked = await checkRateLimit(createPublicClient(), "collection", visitorKey(await headers()));
    if (blocked) return { ok: false, error: blocked };
    const db = await createAuthClient();
    const { data } = await db.auth.getClaims();
    if (!data?.claims?.sub) return failure("UNAUTHENTICATED", "Sign in to keep your tutorials.");
    await write(db);
    return { ok: true, data: null };
  } catch (err) {
    logError({ area, error: err, code: "UPSTREAM_UNAVAILABLE" });
    return failure("UPSTREAM_UNAVAILABLE", "Couldn't save your tutorials. Try again in a moment.");
  }
}

/** Adds tutorials the signed-in visitor finished or skipped to their account's list (v58). */
export async function addMyToursSeenAction(input: unknown): Promise<Result<null>> {
  const parsed = parseInput(addToursSeenInputSchema, input);
  if (!parsed.ok) return parsed;
  return writeTours("account.addToursSeen", (db) => addAccountToursSeen(db, parsed.data.ids));
}

/** Sets the signed-in visitor's Tutorials switch (v58); on, every tutorial shows again. */
export async function setMyToursOnAction(input: unknown): Promise<Result<null>> {
  const parsed = parseInput(setToursOnInputSchema, input);
  if (!parsed.ok) return parsed;
  return writeTours("account.setToursOn", (db) => setAccountToursOn(db, parsed.data.on));
}
