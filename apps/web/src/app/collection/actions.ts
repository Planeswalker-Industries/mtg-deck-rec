"use server";

import { headers } from "next/headers";
import type {
  ActionsApi,
  ApiError,
  CardId,
  CollectionArt,
  CollectionEntry,
  CollectionSharing,
  CollectionTokenEntry,
  CollectionTotals,
  Result,
} from "@mtg/core/contract";
import { shareLink } from "@mtg/core/parse";
import {
  parseInput,
  removeCollectionTokenInputSchema,
  saveCollectionBatchInputSchema,
  setCollectionArtInputSchema,
  setCollectionCardQuantityInputSchema,
  setCollectionPrintingChoiceInputSchema,
  setCollectionSharingInputSchema,
  sharedCollectionInputSchema,
} from "@mtg/core/schemas";
import { z } from "zod";
import {
  accountCollectionArt,
  accountCollectionEntries,
  accountCollectionSharing,
  accountCollectionTokens,
  accountCollectionTotals,
  CollectionRefused,
  commitImport,
  deleteAccountCollection,
  NotSignedInError,
  removeAccountToken,
  requireUserId,
  saveRows,
  setAccountCardQuantity,
  setAccountCollectionArt,
  setAccountPrintingChoice,
  setAccountCollectionSharing,
  sharedCollection,
  startImport,
} from "@/lib/server/account-collection";
import { createAuthClient } from "@/lib/server/auth";
import { logError } from "@/lib/server/error-log";
import { ARCHIDEKT_MAX_PAGE, fetchArchidektCollection, type CollectionLinkChunk } from "@/lib/server/collection-link";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { createPublicClient } from "@/lib/server/supabase";
import { adviceFor, adviceMessage } from "@/lib/import-guides";
import { visitorKey } from "@/lib/server/visitor";

const failure = (code: ApiError["code"], message: string): Result<never> => ({ ok: false, error: { code, message } });

const refusals: Record<CollectionRefused["reason"] | "NOT_SIGNED_IN", Result<never>> = {
  NOT_SIGNED_IN: failure("UNAUTHENTICATED", "Sign in to save your collection to an account."),
  IMPORT_NOT_OPEN: failure("VALIDATION", "That upload expired or already finished. Import the collection again."),
  COLLECTION_TOO_LARGE: failure("PAYLOAD_TOO_LARGE", "That collection is larger than an account can hold for now."),
  CARD_NOT_FOUND: failure("NOT_FOUND", "That card isn't in the catalog any more."),
  PRINTING_NOT_OWNED: failure("VALIDATION", "That printing isn't in your collection any more."),
  CARD_NOT_OWNED: failure("VALIDATION", "That card isn't in your collection any more."),
};

/**
 * The answer for a failed call, and its error ticket: an unexpected failure as an error, a refusal the visitor can't
 * fix by trying again (a collection over the limit, an expired import) as a warning. Signed out is neither.
 */
function failed(area: string, err: unknown, message: string, context?: Record<string, unknown>): Result<never> {
  if (err instanceof NotSignedInError) return refusals.NOT_SIGNED_IN;
  if (err instanceof CollectionRefused) {
    const refusal = refusals[err.reason];
    if (!refusal.ok)
      logError({
        area,
        error: err,
        level: "warning",
        code: refusal.error.code,
        shown: refusal.error.message,
        context: { ...context, reason: err.reason },
      });
    return refusal;
  }
  logError({ area, error: err, code: "UPSTREAM_UNAVAILABLE", shown: message, context });
  return failure("UPSTREAM_UNAVAILABLE", message);
}

async function limited(): Promise<Result<never> | null> {
  const error = await checkRateLimit(createPublicClient(), "collection", visitorKey(await headers()));
  return error ? { ok: false, error } : null;
}

export interface AccountCollectionStatus {
  signedIn: boolean;
  /** null when the account has no saved collection. */
  totals: CollectionTotals | null;
}

/** Whether the visitor is signed in, and their saved collection's totals. Signed-out visitors cost no database calls. */
export async function getAccountCollectionAction(): Promise<Result<AccountCollectionStatus>> {
  try {
    const db = await createAuthClient();
    const { data } = await db.auth.getClaims();
    if (!data?.claims?.sub) return { ok: true, data: { signedIn: false, totals: null } };
    const blocked = await limited();
    if (blocked) return blocked;
    return { ok: true, data: { signedIn: true, totals: await accountCollectionTotals(db) } };
  } catch (err) {
    return failed("collection.status", err, "Couldn't load your collection. Try again in a moment.");
  }
}

/**
 * Saves resolved collection rows to the signed-in user's account in batches of up to 2,000. The first call opens an
 * import; later calls pass its id back. Nothing changes until the call with `final: true`, which applies the import
 * and returns the collection totals.
 */
export async function saveCollectionBatchAction(
  input: Parameters<ActionsApi["saveCollectionBatch"]>[0],
): ReturnType<ActionsApi["saveCollectionBatch"]> {
  const parsed = parseInput(saveCollectionBatchInputSchema, input);
  if (!parsed.ok) return parsed;
  const { importId, sourceApp, mode, rows, tokens = [], final } = parsed.data;
  try {
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    const id = importId ?? (await startImport(db, sourceApp, mode));
    if (rows.length + tokens.length > 0) await saveRows(db, id, rows, tokens);
    return { ok: true, data: { importId: id, totals: final ? await commitImport(db, id) : null } };
  } catch (err) {
    return failed("collection.saveBatch", err, "Couldn't save your collection. Try again in a moment.", {
      importId: importId ?? null,
      sourceApp,
      mode,
      rows: rows.length,
      tokens: tokens.length,
      final: final === true,
    });
  }
}

/** The signed-in user's saved collection, one entry per card, for the collection view. */
export async function getMyCollectionEntriesAction(): Promise<Result<CollectionEntry[]>> {
  try {
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    return { ok: true, data: await accountCollectionEntries(db) };
  } catch (err) {
    return failed("collection.entries", err, "Couldn't load your collection. Try again in a moment.");
  }
}

/** The signed-in user's tokens and emblems, for the group after the cards. */
export async function getMyCollectionTokensAction(): Promise<Result<CollectionTokenEntry[]>> {
  try {
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    return { ok: true, data: await accountCollectionTokens(db) };
  } catch (err) {
    return failed("collection.tokens", err, "Couldn't load your tokens. Try again in a moment.");
  }
}

/** Takes every copy of a token's printing out of the signed-in user's collection. */
export async function removeCollectionTokenAction(input: unknown): Promise<Result<null>> {
  try {
    const parsed = parseInput(removeCollectionTokenInputSchema, input);
    if (!parsed.ok) return parsed;
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    await removeAccountToken(db, parsed.data.tokenPrintingId);
    return { ok: true, data: null };
  } catch (err) {
    return failed("collection.removeToken", err, "Couldn't remove that token. Try again in a moment.");
  }
}

/** Sets how many copies of a card the signed-in user's collection holds; 0 removes it. */
export async function setCollectionCardQuantityAction(input: unknown): Promise<Result<{ cardId: CardId; quantity: number }>> {
  try {
    const parsed = parseInput(setCollectionCardQuantityInputSchema, input);
    if (!parsed.ok) return parsed;
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    const quantity = await setAccountCardQuantity(db, parsed.data.cardId, parsed.data.quantity);
    return { ok: true, data: { cardId: parsed.data.cardId, quantity } };
  } catch (err) {
    return failed("collection.setQuantity", err, "Couldn't update your collection. Try again in a moment.");
  }
}

/** Shows a printing of a card on the signed-in user's collection page (the card zoom's choice); null for the default. */
export async function setCollectionPrintingChoiceAction(input: unknown): Promise<Result<null>> {
  try {
    const parsed = parseInput(setCollectionPrintingChoiceInputSchema, input);
    if (!parsed.ok) return parsed;
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    await setAccountPrintingChoice(db, parsed.data.cardId, parsed.data.choice);
    return { ok: true, data: null };
  } catch (err) {
    return failed("collection.printingChoice", err, "Couldn't save that printing. Try again in a moment.");
  }
}

/** The signed-in user's collection header art. */
export async function getMyCollectionArtAction(): Promise<Result<CollectionArt | null>> {
  try {
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    return { ok: true, data: await accountCollectionArt(db) };
  } catch (err) {
    return failed("collection.art", err, "Couldn't load your collection's art. Try again in a moment.");
  }
}

/** Picks the signed-in user's collection header art; null goes back to the default. */
export async function setCollectionArtAction(input: unknown): Promise<Result<CollectionArt | null>> {
  try {
    const parsed = parseInput(setCollectionArtInputSchema, input);
    if (!parsed.ok) return parsed;
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    return { ok: true, data: await setAccountCollectionArt(db, parsed.data.art) };
  } catch (err) {
    return failed("collection.setArt", err, "Couldn't change your collection's art. Try again in a moment.");
  }
}

/** Removes every card and token from the signed-in user's saved collection. */
export async function deleteCollectionAction(): Promise<Result<null>> {
  try {
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    await deleteAccountCollection(db);
    return { ok: true, data: null };
  } catch (err) {
    return failed("collection.clear", err, "Couldn't clear your collection. Try again in a moment.");
  }
}

/** The signed-in user's sharing state, for the share control on their collection. */
export async function getMyCollectionSharingAction(): Promise<Result<CollectionSharing | null>> {
  try {
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    return { ok: true, data: await accountCollectionSharing(db) };
  } catch (err) {
    return failed("collection.sharingStatus", err, "Couldn't check whether your collection is shared. Try again in a moment.");
  }
}

/** Turns the link to the signed-in user's collection on or off. */
export async function setCollectionSharingAction(
  input: Parameters<ActionsApi["setCollectionSharing"]>[0],
): ReturnType<ActionsApi["setCollectionSharing"]> {
  try {
    const parsed = parseInput(setCollectionSharingInputSchema, input);
    if (!parsed.ok) return parsed;
    const blocked = await limited();
    if (blocked) return blocked;
    const db = await createAuthClient();
    await requireUserId(db);
    return { ok: true, data: await setAccountCollectionSharing(db, parsed.data.shared) };
  } catch (err) {
    return failed("collection.setSharing", err, "Couldn't change sharing. Try again in a moment.");
  }
}

/** Someone's shared collection, for anyone with its link. Its own rate limit: a collection can be very large. */
export async function getSharedCollectionAction(
  input: Parameters<ActionsApi["getSharedCollection"]>[0],
): ReturnType<ActionsApi["getSharedCollection"]> {
  try {
    const parsed = parseInput(sharedCollectionInputSchema, input);
    if (!parsed.ok) return parsed;
    const db = createPublicClient();
    const error = await checkRateLimit(db, "shared_collection", visitorKey(await headers()));
    if (error) return { ok: false, error };
    const shared = await sharedCollection(db, parsed.data.code);
    return shared ? { ok: true, data: shared } : failure("NOT_FOUND", "This collection isn't shared.");
  } catch (err) {
    return failed("collection.shared", err, "Couldn't load this collection. Try again in a moment.");
  }
}

/** Longest link the import box will send. Real collection links are well under a hundred characters. */
const MAX_LINK_CHARS = 2_048;

const importLinkInputSchema = z.object({
  url: z.string().trim().min(1, "Paste a link to a collection.").max(MAX_LINK_CHARS, "That link is too long."),
  page: z.int().min(1).max(ARCHIDEKT_MAX_PAGE),
});

export type CollectionLinkImport = CollectionLinkChunk & { source: "archidekt"; sourceUrl: string };

/**
 * A public collection from a pasted share link, as CSV for the same parser an upload goes through. Only Archidekt
 * links can be read; the box answers the others itself (`ImportGuide`), and here they get the same words.
 *
 * A large collection comes in several calls: each returns up to four export pages and the page to ask for next, and
 * the import calls again until `nextPage` is null. Every call counts against the `import` rate limit.
 */
export async function importCollectionFromLinkAction(input: { url: string; page: number }): Promise<Result<CollectionLinkImport>> {
  const parsed = importLinkInputSchema.safeParse(input);
  if (!parsed.success) return failure("VALIDATION", parsed.error.issues[0]?.message ?? "That link can't be imported.");
  const { url, page } = parsed.data;

  const link = shareLink(url);
  if (link?.kind !== "collection") {
    const advice = link && adviceFor(link, "collection");
    return advice
      ? failure(link.kind === "export" ? "UPSTREAM_NOT_AUTHORIZED" : "VALIDATION", adviceMessage(advice))
      : failure("VALIDATION", "Paste a link to a public Archidekt collection, like https://archidekt.com/collection/v2/123456.");
  }

  try {
    const db = createPublicClient();
    const error = await checkRateLimit(db, "import", visitorKey(await headers()));
    if (error) return { ok: false, error };
    const result = await fetchArchidektCollection(db, link.collectionId, page);
    if (!result.ok) return result;
    return {
      ok: true,
      data: { ...result.data, source: "archidekt", sourceUrl: `https://archidekt.com/collection/v2/${link.collectionId}` },
    };
  } catch (err) {
    return failed("collection.importLink", err, "Couldn't load that Archidekt collection. Try again in a moment.", {
      source: link.site,
      page,
    });
  }
}
