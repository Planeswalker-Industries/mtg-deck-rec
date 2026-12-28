"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import type { ActionsApi, ApiError, Result, SavedDeckSummary } from "@mtg/core/contract";
import {
  copyDeckInputSchema,
  deckBuiltInputSchema,
  deckVisibilityInputSchema,
  deleteDeckInputSchema,
  duplicateDeckInputSchema,
  openSavedDeckInputSchema,
  parseInput,
  renameDeckInputSchema,
  saveDeckInputSchema,
} from "@mtg/core/schemas";
import { createAuthClient, getCurrentUser, sessionEnded } from "@/lib/server/auth";
import { checkRateLimit } from "@/lib/server/rate-limit";
import {
  copyDeck,
  DeckRefused,
  DeckWriteDenied,
  deleteDeck,
  duplicateDeck,
  listMyDecks,
  loadHomeDecks,
  openSavedDeck,
  renameDeck,
  saveDeck,
  setDeckBuilt,
  setDeckVisibility,
  type DeckRefusal,
  type HomeDecks,
} from "@/lib/server/saved-decks";
import { createPublicClient } from "@/lib/server/supabase";
import { visitorKey } from "@/lib/server/visitor";
import { logError } from "@/lib/server/error-log";
import { HOME_RECENT_DECKS } from "@/lib/home-returning";

const failure = (code: ApiError["code"], message: string): Result<never> => ({ ok: false, error: { code, message } });

const refusals: Record<DeckRefusal, Result<never>> = {
  NOT_SIGNED_IN: failure("UNAUTHENTICATED", "Sign in to save decks to your account."),
  DECK_NOT_FOUND: failure("NOT_FOUND", "That deck no longer exists."),
  DECK_NAME_REQUIRED: failure("VALIDATION", "Give the deck a name."),
  DECK_TOO_LARGE: failure("PAYLOAD_TOO_LARGE", "That deck has more cards than we can save."),
  TOO_MANY_DECKS: failure("VALIDATION", "You've reached the limit on saved decks. Delete one to make room."),
  PUBLIC_LOCKED: failure("VALIDATION", "Others built or copied this deck, so it stays public."),
};

/** The answer for a failed deck write, and its error ticket. A refusal (not the owner, over a limit) isn't a failure. */
async function failed(area: string, err: unknown, message: string): Promise<Result<never>> {
  if (err instanceof DeckRefused) return refusals[err.reason];
  if (err instanceof DeckWriteDenied && (await sessionEnded())) return refusals.NOT_SIGNED_IN;
  logError({ area, error: err, code: "UPSTREAM_UNAVAILABLE", shown: message });
  return failure("UPSTREAM_UNAVAILABLE", message);
}

/** Deck writes share one bucket, so renaming in a loop costs the same budget as saving. */
async function limited(): Promise<Result<never> | null> {
  const error = await checkRateLimit(createPublicClient(), "deck_write", visitorKey(await headers()));
  return error ? { ok: false, error } : null;
}

/** The list is a Server Component read, so every write has to invalidate it. */
function refreshList(): void {
  revalidatePath("/decks");
}

export async function saveDeckAction(input: Parameters<ActionsApi["saveDeck"]>[0]): ReturnType<ActionsApi["saveDeck"]> {
  const parsed = parseInput(saveDeckInputSchema, input);
  if (!parsed.ok) return parsed;
  const blocked = await limited();
  if (blocked) return blocked;
  try {
    const saved = await saveDeck(await createAuthClient(), parsed.data);
    refreshList();
    return { ok: true, data: saved };
  } catch (err) {
    return failed("decks.saveDeck", err, "Couldn't save that deck. Try again in a moment.");
  }
}

/** The caller's decks for a client component (the collection import's new-card check); My decks reads its own. */
export async function listMyDecksAction(): Promise<Result<SavedDeckSummary[]>> {
  try {
    const user = await getCurrentUser();
    if (!user) return refusals.NOT_SIGNED_IN;
    return { ok: true, data: await listMyDecks(await createAuthClient(), user.id) };
  } catch (err) {
    return failed("decks.listMyDecks", err, "Couldn't load your decks. Try again in a moment.");
  }
}

/** More opened-deck codes than this say nothing new about which decks are recent: the browser keeps ten. */
const MAX_OPENED_CODES = 10;

/** Home's recent decks for a returning player: a read of the caller's own decks, ordered by what their browser opened. */
export async function getHomeDecksAction(input: { codes: string[] }): Promise<Result<HomeDecks>> {
  // Only deck codes get through, by the schema that guards opening one.
  const codes = (Array.isArray(input?.codes) ? input.codes.slice(0, MAX_OPENED_CODES) : []).filter(
    (code) => parseInput(openSavedDeckInputSchema, { code }).ok,
  );
  try {
    const user = await getCurrentUser();
    if (!user) return refusals.NOT_SIGNED_IN;
    return { ok: true, data: await loadHomeDecks(await createAuthClient(), user.id, codes, HOME_RECENT_DECKS) };
  } catch (err) {
    return failed("decks.getHomeDecks", err, "Couldn't load your decks. Try again in a moment.");
  }
}

/**
 * Reopens one of the caller's decks in the tool. A read, but a Server Action rather than a page read: the tool is a
 * client component that decides what to open after it mounts, and /upgrade stays a static shell.
 */
export async function openSavedDeckAction(input: Parameters<ActionsApi["openSavedDeck"]>[0]): ReturnType<ActionsApi["openSavedDeck"]> {
  const parsed = parseInput(openSavedDeckInputSchema, input);
  if (!parsed.ok) return parsed;
  const blocked = await limited();
  if (blocked) return blocked;
  try {
    const user = await getCurrentUser();
    if (!user) return refusals.NOT_SIGNED_IN;
    return { ok: true, data: await openSavedDeck(await createAuthClient(), parsed.data.code, user.id) };
  } catch (err) {
    return failed("decks.openSavedDeck", err, "Couldn't open that deck. Try again in a moment.");
  }
}

export async function renameDeckAction(input: Parameters<ActionsApi["renameDeck"]>[0]): ReturnType<ActionsApi["renameDeck"]> {
  const parsed = parseInput(renameDeckInputSchema, input);
  if (!parsed.ok) return parsed;
  const blocked = await limited();
  if (blocked) return blocked;
  try {
    await renameDeck(await createAuthClient(), parsed.data.deckId, parsed.data.name);
    refreshList();
    return { ok: true, data: null };
  } catch (err) {
    return failed("decks.renameDeck", err, "Couldn't rename that deck. Try again in a moment.");
  }
}

export async function duplicateDeckAction(input: Parameters<ActionsApi["duplicateDeck"]>[0]): ReturnType<ActionsApi["duplicateDeck"]> {
  const parsed = parseInput(duplicateDeckInputSchema, input);
  if (!parsed.ok) return parsed;
  const blocked = await limited();
  if (blocked) return blocked;
  try {
    const deckId = await duplicateDeck(await createAuthClient(), parsed.data.deckId, parsed.data.name);
    refreshList();
    return { ok: true, data: { deckId } };
  } catch (err) {
    return failed("decks.duplicateDeck", err, "Couldn't copy that deck. Try again in a moment.");
  }
}

/**
 * Copies another player's deck into the caller's decks: Edit on a deck they don't own opens their own copy, and
 * Assemble's BUILT! makes a built one.
 */
export async function copyDeckAction(input: Parameters<ActionsApi["copyDeck"]>[0]): ReturnType<ActionsApi["copyDeck"]> {
  const parsed = parseInput(copyDeckInputSchema, input);
  if (!parsed.ok) return parsed;
  const blocked = await limited();
  if (blocked) return blocked;
  try {
    const copy = await copyDeck(await createAuthClient(), parsed.data.deckId, parsed.data.built === true);
    refreshList();
    return { ok: true, data: copy };
  } catch (err) {
    return failed("decks.copyDeck", err, "Couldn't copy that deck. Try again in a moment.");
  }
}

export async function setDeckVisibilityAction(
  input: Parameters<ActionsApi["setDeckVisibility"]>[0],
): ReturnType<ActionsApi["setDeckVisibility"]> {
  const parsed = parseInput(deckVisibilityInputSchema, input);
  if (!parsed.ok) return parsed;
  const blocked = await limited();
  if (blocked) return blocked;
  try {
    await setDeckVisibility(await createAuthClient(), parsed.data.deckId, parsed.data.isPublic);
    refreshList();
    return { ok: true, data: null };
  } catch (err) {
    return failed("decks.setDeckVisibility", err, "Couldn't change who can see that deck. Try again in a moment.");
  }
}

export async function setDeckBuiltAction(input: Parameters<ActionsApi["setDeckBuilt"]>[0]): ReturnType<ActionsApi["setDeckBuilt"]> {
  const parsed = parseInput(deckBuiltInputSchema, input);
  if (!parsed.ok) return parsed;
  const blocked = await limited();
  if (blocked) return blocked;
  try {
    await setDeckBuilt(await createAuthClient(), parsed.data.deckId, parsed.data.isBuilt);
    refreshList();
    return { ok: true, data: null };
  } catch (err) {
    return failed("decks.setDeckBuilt", err, "Couldn't mark that deck. Try again in a moment.");
  }
}

export async function deleteDeckAction(input: Parameters<ActionsApi["deleteDeck"]>[0]): ReturnType<ActionsApi["deleteDeck"]> {
  const parsed = parseInput(deleteDeckInputSchema, input);
  if (!parsed.ok) return parsed;
  const blocked = await limited();
  if (blocked) return blocked;
  try {
    await deleteDeck(await createAuthClient(), parsed.data.deckId);
    refreshList();
    return { ok: true, data: null };
  } catch (err) {
    return failed("decks.deleteDeck", err, "Couldn't delete that deck. Try again in a moment.");
  }
}
