import { expect } from "@playwright/test";
import { supabaseEnv } from "./mailpit";

/**
 * What the account's rows really hold, read past the app with the local project's secret key: a page can show a save that
 * never landed. Only ever a local database (`supabaseEnv` refuses any other).
 */
async function read<T>(path: string): Promise<T> {
  const { url } = supabaseEnv();
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("Reading saved rows needs SUPABASE_SECRET_KEY, the local project's.");
  const res = await fetch(`${url}${path}`, { headers: { apikey: key } });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

interface DeckRow {
  code: string;
  is_public: boolean;
  updated_at: string;
  deck_cards: { quantity: number; section: string; app_placed: boolean; cards: { name: string } }[];
}

/** More accounts than one run makes. */
const ACCOUNTS_READ = 1000;

/** The decks the account of `email` has, oldest first, each with its cards by name. */
export async function decksOf(email: string) {
  const { users } = await read<{ users: { id: string; email: string }[] }>(`/auth/v1/admin/users?per_page=${ACCOUNTS_READ}`);
  const user = users.find((u) => u.email === email);
  if (!user) throw new Error(`No account for ${email}`);
  const rows = await read<DeckRow[]>(
    `/rest/v1/decks?user_id=eq.${user.id}&order=created_at&select=code,is_public,updated_at,deck_cards(quantity,section,app_placed,cards(name))`,
  );
  return rows.map((row) => ({
    code: row.code,
    isPublic: row.is_public,
    cards: Object.fromEntries(row.deck_cards.map((c) => [c.cards.name, c.quantity]).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1))),
    commanders: row.deck_cards.filter((c) => c.section === "commander").map((c) => c.cards.name),
    placedByApp: row.deck_cards.filter((c) => c.app_placed).map((c) => c.cards.name),
  }));
}

/** Waits until the account's only deck holds, or no longer holds, a card. */
export const expectStored = (email: string, card: string, held: boolean) =>
  expect.poll(async () => (await decksOf(email)).map((deck) => card in deck.cards), { timeout: 30_000 }).toEqual([held]);
