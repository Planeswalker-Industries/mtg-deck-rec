import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

export type PublicClient = SupabaseClient<Database>;

/** PostgREST's code for a function the database doesn't have: the app is live before its migration. */
export const NO_SUCH_FUNCTION = "PGRST202";

/**
 * Server-side client with the publishable key: reads public catalog data through RLS.
 * No session: the deck tool works without an account. `fetch` lets a script watch the client's requests.
 */
export function createPublicClient(fetch?: typeof globalThis.fetch): PublicClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Supabase isn't configured: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (see apps/web/.env.example).",
    );
  }
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(fetch ? { global: { fetch } } : {}),
  });
}
