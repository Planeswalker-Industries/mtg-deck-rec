import type { CollectionCopies } from "@mtg/core/collection";
import type {
  CardId,
  CollectionArt,
  CollectionEntry,
  CollectionSharing,
  CollectionTokenEntry,
  CollectionTotals,
  DeckId,
  Finish,
  PrintingChoice,
  PrintingId,
  ResolvedCollectionRow,
  ResolvedTokenRow,
  SharedCollection,
  SourceApp,
  TokenPrintingId,
} from "@mtg/core/contract";
import type { CollectionExportRow } from "@mtg/core/parse";
import type { createAuthClient } from "./auth";
import type { PublicClient } from "./supabase";

type AuthClient = Awaited<ReturnType<typeof createAuthClient>>;

/** The request has no signed-in user. */
export class NotSignedInError extends Error {
  constructor() {
    super("Not signed in.");
  }
}

const REFUSALS = [
  "IMPORT_NOT_OPEN",
  "COLLECTION_TOO_LARGE",
  "CARD_NOT_FOUND",
  "PRINTING_NOT_OWNED",
  "CARD_NOT_OWNED",
  "NOT_SIGNED_IN",
] as const;

/** The database refused a collection write: the import already finished or expired, or the collection is too large. */
export class CollectionRefused extends Error {
  constructor(readonly reason: (typeof REFUSALS)[number]) {
    super(`Collection write refused: ${reason}`);
  }
}

/** The database's error as one of ours; the original rides along as the cause, so its code and hint reach the ticket. */
function writeFailed(action: string, error: { message: string }): Error {
  const reason = REFUSALS.find((r) => error.message.includes(r));
  if (reason === "NOT_SIGNED_IN") return new NotSignedInError();
  return reason ? new CollectionRefused(reason) : new Error(`${action} failed: ${error.message}`, { cause: error });
}

/**
 * Collections saved to an account. Every call goes through the visitor's own session: reads are limited to their rows
 * by row-level security, and writes go through database functions that only act on the signed-in user. Nothing here
 * takes a user id from the caller.
 */
export async function requireUserId(db: AuthClient): Promise<string> {
  const { data } = await db.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) throw new NotSignedInError();
  return userId;
}

export async function startImport(db: AuthClient, sourceApp: SourceApp, mode: "replace" | "merge"): Promise<string> {
  const { data, error } = await db.rpc("start_collection_import", { p_source_app: sourceApp, p_mode: mode });
  if (error) throw writeFailed("Starting a collection import", error);
  return String(data);
}

/** Stages cards and tokens in one import, so a replacement takes the place of both at once. */
export async function saveRows(
  db: AuthClient,
  importId: string,
  rows: readonly ResolvedCollectionRow[],
  tokens: readonly ResolvedTokenRow[],
): Promise<void> {
  const copy = ({ finish, condition, lang, quantity }: ResolvedCollectionRow | ResolvedTokenRow) => ({ finish, condition, lang, quantity });
  const payload = [
    ...rows.map((row) => ({ ...copy(row), cardId: row.cardId, printingId: row.printingId })),
    ...tokens.map((row) => ({ ...copy(row), tokenPrintingId: row.tokenPrintingId })),
  ];
  const { error } = await db.rpc("save_collection_rows", { p_import_id: Number(importId), p_rows: payload });
  if (error) throw writeFailed("Saving collection rows", error);
}

const toTotals = (value: unknown): CollectionTotals => {
  const v = (value ?? {}) as Record<string, unknown>;
  return {
    uniqueCards: typeof v.uniqueCards === "number" ? v.uniqueCards : 0,
    totalQuantity: typeof v.totalQuantity === "number" ? v.totalQuantity : 0,
    updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : new Date().toISOString(),
  };
};

export async function commitImport(db: AuthClient, importId: string): Promise<CollectionTotals> {
  const { data, error } = await db.rpc("commit_collection_import", { p_import_id: Number(importId) });
  if (error) throw writeFailed("Finishing the collection import", error);
  return toTotals(data);
}

/** The signed-in user's collection totals, or null when they haven't saved one. */
export async function accountCollectionTotals(db: AuthClient): Promise<CollectionTotals | null> {
  const { data, error } = await db.rpc("my_collection_totals");
  if (error) throw new Error(`Loading collection totals failed: ${error.message}`);
  const totals = toTotals(data);
  return totals.uniqueCards > 0 ? totals : null;
}

/** The signed-in user's collection, one entry per card (copies summed across printings). */
export async function accountCollectionEntries(db: AuthClient): Promise<CollectionEntry[]> {
  const { data, error } = await db.rpc("my_collection_entries");
  if (error) throw new Error(`Loading the collection failed: ${error.message}`);
  return (data ?? []) as unknown as CollectionEntry[];
}

/** The signed-in user's tokens and emblems, one entry per printing with that printing's own images. */
export async function accountCollectionTokens(db: AuthClient): Promise<CollectionTokenEntry[]> {
  const { data, error } = await db.rpc("my_collection_tokens");
  if (error) throw new Error(`Loading the collection's tokens failed: ${error.message}`);
  return (data ?? []) as unknown as CollectionTokenEntry[];
}

/** Takes every copy of a token's printing out of the caller's collection; row-level security limits it to their own. */
export async function removeAccountToken(db: AuthClient, tokenPrintingId: TokenPrintingId): Promise<void> {
  const { error } = await db.from("collection_tokens").delete().eq("token_printing_id", tokenPrintingId);
  if (error) throw new Error(`Removing a token failed: ${error.message}`);
}

/**
 * The signed-in user's copies per card and the copies each of their other built decks holds (T059), for
 * recommendations. `deckId` is the deck being improved: its copies are its own, never a conflict.
 */
export async function accountCollectionCopies(db: AuthClient, deckId?: DeckId): Promise<CollectionCopies> {
  const { data, error } = await db.rpc("my_card_availability", deckId ? { p_deck_id: deckId } : {});
  if (error) throw new Error(`Loading the collection failed: ${error.message}`);
  const value = (data ?? {}) as {
    owned?: [number, number][];
    built?: { id: string; code: string; name: string; cards: [number, number][] }[];
  };
  return {
    owned: new Map(value.owned ?? []),
    builtDecks: (value.built ?? []).map((d) => ({
      deck: { deckId: d.id as DeckId, code: d.code, name: d.name },
      copies: new Map(d.cards),
    })),
  };
}

export async function accountOwnedCardIds(db: AuthClient): Promise<CardId[]> {
  const { data, error } = await db.rpc("my_owned_card_ids");
  if (error) throw new Error(`Loading owned cards failed: ${error.message}`);
  return ((data ?? []) as number[]).map((id) => id as CardId);
}

/** Sets a card's total copies in the caller's collection through set_collection_card_quantity; returns the new total. */
export async function setAccountCardQuantity(db: AuthClient, cardId: CardId, quantity: number): Promise<number> {
  const { data, error } = await db.rpc("set_collection_card_quantity", { p_card_id: cardId, p_quantity: quantity });
  if (error) throw writeFailed("Updating the collection", error);
  return data ?? 0;
}

export async function deleteAccountCollection(db: AuthClient): Promise<void> {
  // Row-level security limits each delete to the caller's own rows; PostgREST still requires a filter. Tokens first: if
  // the second delete fails, the collection still shows and can be cleared again, where tokens left alone would not.
  const { error: tokensError } = await db.from("collection_tokens").delete().gte("id", 0);
  if (tokensError) throw new Error(`Deleting the collection's tokens failed: ${tokensError.message}`);
  const { error } = await db.from("collection_items").delete().gte("id", 0);
  if (error) throw new Error(`Deleting the collection failed: ${error.message}`);
}

const toSharing = (value: unknown): CollectionSharing | null => {
  const v = value as { code?: unknown; shared?: unknown } | null;
  return v && typeof v.code === "string" ? { code: v.code, shared: v.shared === true } : null;
};

/** Whether the signed-in user's collection has a link that works, or null when they have never shared it. */
export async function accountCollectionSharing(db: AuthClient): Promise<CollectionSharing | null> {
  const { data, error } = await db.rpc("my_collection_sharing");
  if (error) throw new Error(`Loading collection sharing failed: ${error.message}`);
  return toSharing(data);
}

/** Turns the link to the signed-in user's collection on or off. The code stays the same either way. */
export async function setAccountCollectionSharing(db: AuthClient, shared: boolean): Promise<CollectionSharing> {
  const { data, error } = await db.rpc("set_collection_sharing", { p_shared: shared });
  if (error) throw writeFailed("Changing collection sharing", error);
  const sharing = toSharing(data);
  if (!sharing) throw new Error("Changing collection sharing returned nothing.");
  return sharing;
}

/** Anyone's shared collection by its code; null when the code is unknown or the collection isn't shared. */
export async function sharedCollection(db: PublicClient, code: string): Promise<SharedCollection | null> {
  const { data, error } = await db.rpc("shared_collection", { p_code: code });
  if (error) throw new Error(`Loading shared collection ${code} failed: ${error.message}`);
  const v = data as { displayName?: unknown; entries?: unknown; tokens?: unknown; art?: unknown } | null;
  if (!v) return null;
  return {
    displayName: typeof v.displayName === "string" && v.displayName.trim() !== "" ? v.displayName : null,
    entries: (v.entries ?? []) as CollectionEntry[],
    tokens: (v.tokens ?? []) as CollectionTokenEntry[],
    art: toArt(v.art),
  };
}

/** The database's header art value as the contract's, or null when none is set. */
function toArt(value: unknown): CollectionArt | null {
  const v = value as { cardId?: unknown; printingId?: unknown } | null;
  if (!v || typeof v.cardId !== "number") return null;
  return { cardId: v.cardId as CardId, printingId: typeof v.printingId === "string" ? (v.printingId as PrintingId) : null };
}

/** Shows this printing of a card on the signed-in user's collection page; null goes back to the default. */
export async function setAccountPrintingChoice(db: AuthClient, cardId: CardId, choice: PrintingChoice | null): Promise<void> {
  const { error } = await db.rpc("set_collection_printing_choice", {
    p_card_id: cardId,
    // The function's own null branch clears the choice; the generated types don't know it takes nulls.
    p_printing_id: (choice?.printingId ?? null) as unknown as string,
    p_finish: (choice?.finish ?? null) as unknown as string,
  });
  if (error) throw writeFailed("Choosing a printing", error);
}

/** The signed-in user's collection header art, or null for the default. */
export async function accountCollectionArt(db: AuthClient): Promise<CollectionArt | null> {
  const { data, error } = await db.rpc("my_collection_art");
  if (error) throw new Error(`Loading the collection art failed: ${error.message}`);
  return toArt(data);
}

/** Picks the signed-in user's collection header art; null goes back to the default. */
export async function setAccountCollectionArt(db: AuthClient, art: CollectionArt | null): Promise<CollectionArt | null> {
  const { error } = await db.rpc("set_my_collection_art", {
    p_card_id: (art?.cardId ?? null) as unknown as number,
    p_printing_id: (art?.printingId ?? null) as unknown as string,
  });
  if (error) throw writeFailed("Choosing the collection art", error);
  return art;
}

/** Rows per read of the export: PostgREST answers at most a thousand rows a request. */
const EXPORT_PAGE_ROWS = 1000;

/** Reads a query's rows page by page, past PostgREST's row cap. `page` must order them, or pages could overlap. */
async function everyRow<Row>(
  page: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += EXPORT_PAGE_ROWS) {
    const { data, error } = await page(from, from + EXPORT_PAGE_ROWS - 1);
    if (error) throw new Error(`Loading the collection for export failed: ${error.message}`);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < EXPORT_PAGE_ROWS) return rows;
  }
}

/**
 * Every stored row of the signed-in user's collection, cards and then tokens, with its name and printing, for the
 * export. Read through the visitor's session, so row-level security limits it to their own rows.
 */
export async function accountCollectionExportRows(db: AuthClient): Promise<CollectionExportRow[]> {
  const cards = await everyRow((from, to) =>
    db
      .from("collection_items")
      .select("id, quantity, finish, condition, lang, printing_id, cards(name), printings(set_code, collector_number)")
      .order("id")
      .range(from, to),
  );
  const tokens = await everyRow((from, to) =>
    db
      .from("collection_tokens")
      .select("id, quantity, finish, condition, lang, token_printing_id, token_printings(name, set_code, collector_number)")
      .order("id")
      .range(from, to),
  );
  const copy = (row: (typeof cards)[number] | (typeof tokens)[number]) => ({
    finish: row.finish as Finish,
    quantity: row.quantity,
    condition: row.condition,
    lang: row.lang,
  });
  return [
    ...cards.map((row) => ({
      ...copy(row),
      name: row.cards.name,
      setCode: row.printings?.set_code ?? null,
      collectorNumber: row.printings?.collector_number ?? null,
      scryfallId: row.printing_id,
    })),
    ...tokens.map((row) => ({
      ...copy(row),
      name: row.token_printings.name,
      setCode: row.token_printings.set_code,
      collectorNumber: row.token_printings.collector_number,
      scryfallId: row.token_printing_id,
    })),
  ];
}
