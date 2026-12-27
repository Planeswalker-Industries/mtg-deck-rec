import type { CardId, CardSummary } from "@mtg/core/contract";
import { deckBudgetSchema, MAX_DECK_NAME_CHARS, recContextSchema, statChoicesSchema } from "@mtg/core/schemas";
import { z } from "zod";
import type { BuildState } from "@/components/deck/build/use-deck-build";
import { BUILT_DECK_KEY, BUILT_DECK_VERSION, SAVED_MAX_AGE_MS } from "@/lib/deck-storage-keys";
import { BUILD_DECK_HREF, UPGRADE_DECK_HREF } from "@/lib/constants";
import { RESUME_BUILD, RESUME_DECK, RESUME_PARAM } from "@/lib/pending-save";
import { clearSavedDeck, peekSavedDeck, updateSavedDeck, type SavedDeck } from "@/lib/saved-deck";
import { storedCardSchema } from "@/lib/stored-card";

/*
 * The built deck, kept in this browser beside the last pasted one (`saved-deck.ts`) until it is saved or a newer build
 * replaces it, so a reload and Back show it again. One deck is kept. The viewer's collection isn't stored with it: it
 * is read where it lives when the deck comes back.
 */

export type ReadyBuild = Extract<BuildState, { status: "ready" }>;

/** A build is about 150 KB; one far past that isn't kept rather than crowd the deck and round out of the quota. */
const MAX_BUILT_CHARS = 500_000;

const bracket = z.literal([1, 2, 3, 4, 5]);
const cardId = z.int().positive();
const entry = z.looseObject({ cardId, quantity: z.int().positive(), section: z.string() });
const category = z.enum(["creature", "instant", "sorcery", "artifact", "enchantment", "planeswalker", "battle", "land"]);
const score = z.looseObject({
  total: z.number(),
  components: z.record(z.string(), z.number().nullable()),
  effectiveWeights: z.record(z.string(), z.number()),
});
const owned = z.looseObject({ quantity: z.number() }).nullable();
const commanders = z.array(storedCardSchema).min(1).max(2);
const ids = z.array(cardId);

const resultSchema = z.looseObject({
  commanderKey: z.looseObject({ slug: z.string().nullable(), commanders, deckCount: z.number() }),
  confidence: z.string(),
  groups: z.array(
    z.looseObject({
      category,
      cards: z.array(z.looseObject({ card: storedCardSchema, origin: z.enum(["kept", "pick", "fill"]), owned, score })),
    }),
  ),
  basics: z.array(z.looseObject({ card: storedCardSchema, quantity: z.int().positive() })),
  combos: z.array(z.looseObject({ card: storedCardSchema, url: z.string().startsWith("https://"), results: z.array(z.string()) })),
  estimatedBracket: bracket,
  bracketSignals: z.looseObject({
    gameChangerCount: z.number(),
    comboBracket: bracket.nullable(),
    gameChangerCategoryIds: z.record(z.string(), ids),
    massLandDenialIds: ids,
    extraTurnIds: ids,
  }),
  shortfall: z.looseObject({ budgeted: z.boolean(), excludesGameChangers: z.boolean(), openSlots: z.number(), missingIds: ids }).optional(),
  feasibility: z.looseObject({
    slots: z.number(),
    filled: z.number(),
    filledByValue: z.number(),
    open: z.number(),
    collectionGaps: z.array(z.string()),
  }),
});

const storedBuildSchema = z.object({
  version: z.literal(BUILT_DECK_VERSION),
  savedAt: z.number(),
  fromCollection: z.boolean(),
  request: z.object({
    commanders,
    bracket,
    competitive: z.boolean().optional(),
    kept: z.array(entry).optional(),
    list: z.object({ entries: z.array(entry), cards: z.array(storedCardSchema) }).optional(),
    choices: statChoicesSchema.optional(),
    budget: deckBudgetSchema.optional(),
    savedAs: z.object({ name: z.string().max(MAX_DECK_NAME_CHARS), isPublic: z.boolean() }).optional(),
  }),
  context: recContextSchema,
  upgrade: z.object({ budget: deckBudgetSchema.nullable() }).optional(),
  result: resultSchema,
});

/** Keeps the build, replacing the one kept before. */
export function saveBuiltDeck(build: ReadyBuild): void {
  const { request, context, result, fromCollection, upgrade } = build;
  try {
    const json = JSON.stringify({
      version: BUILT_DECK_VERSION,
      savedAt: Date.now(),
      fromCollection,
      request: {
        ...request,
        ...(request.list ? { list: { entries: request.list.entries, cards: [...request.list.cards.values()] } } : {}),
      },
      // Thousands of owned ids, and stale by the next visit.
      context: { ...context, ownership: null },
      ...(upgrade ? { upgrade } : {}),
      result,
    });
    if (json.length > MAX_BUILT_CHARS) localStorage.removeItem(BUILT_DECK_KEY);
    else localStorage.setItem(BUILT_DECK_KEY, json);
  } catch {
    // Storage is blocked or full: a reload starts over.
  }
}

/** The kept build and when it was built, its context without a collection; null when there is none to trust. */
export function loadBuiltDeck(): (ReadyBuild & { savedAt: number }) | null {
  try {
    const stored = localStorage.getItem(BUILT_DECK_KEY);
    if (stored === null) return null;
    const parsed = storedBuildSchema.safeParse(JSON.parse(stored));
    if (!parsed.success || Date.now() - parsed.data.savedAt > SAVED_MAX_AGE_MS) {
      clearBuiltDeck();
      return null;
    }
    const { savedAt, fromCollection, request, context, upgrade, result } = parsed.data;
    const list = request.list;
    return {
      status: "ready",
      savedAt,
      fromCollection,
      // The schema checked what the screens read; the rest of each contract type rides along as stored.
      request: {
        ...request,
        ...(list ? { list: { entries: list.entries, cards: new Map(list.cards.map((card) => [card.id, card])) } } : {}),
      } as ReadyBuild["request"],
      context,
      ...(upgrade ? { upgrade: { budget: upgrade.budget ?? null } } : {}),
      result: result as unknown as ReadyBuild["result"],
    };
  } catch {
    return null;
  }
}

export function clearBuiltDeck(): void {
  try {
    localStorage.removeItem(BUILT_DECK_KEY);
  } catch {
    // Storage is blocked; there's nothing stored to clear.
  }
}

const sameCommanders = (a: readonly CardId[], b: readonly CardId[]) =>
  a.length === b.length && [...a].sort((x, y) => x - y).join() === [...b].sort((x, y) => x - y).join();

const idsOf = (cards: readonly CardSummary[]) => cards.map((card) => card.id);

/** Drops the kept build when it is for these commanders: the player saved that deck, or put it aside. */
export function forgetBuiltDeck(commanderIds: readonly CardId[]): void {
  const build = loadBuiltDeck();
  if (build && sameCommanders(idsOf(build.request.commanders), commanderIds)) clearBuiltDeck();
}

/** A deck with these commanders is in the account now: neither remembered copy is an unsaved deck any more. */
export function markDeckSaved(commanderIds: readonly CardId[], code: string): void {
  forgetBuiltDeck(commanderIds);
  const deck = peekSavedDeck();
  if (deck?.commanders && !deck.accountCode && sameCommanders(idsOf(deck.commanders), commanderIds)) updateSavedDeck({ accountCode: code });
}

/**
 * What the Save sheet should open on for a deck with these commanders, as the remembered deck holds it: a round's save
 * given up at sign-in is the built deck's choice too.
 */
export function rememberedSaveChoice(commanderIds: readonly CardId[]): { name: string | null; isPrivate: boolean } | null {
  const deck = peekSavedDeck();
  if (!deck?.commanders || deck.accountCode || !sameCommanders(idsOf(deck.commanders), commanderIds)) return null;
  return { name: deck.deckName ?? null, isPrivate: deck.isPublic === false };
}

/** The player cleared the deck: nothing of theirs stays remembered, the built one included (/privacy names Clear). */
export function discardRememberedDeck(): void {
  clearBuiltDeck();
  clearSavedDeck();
}

/**
 * The deck in this browser that isn't in an account: the built deck or the pasted one, whichever is newer. `build` also
 * comes with a pasted deck that began as it (taken into a round), for what its cards cost to buy without a collection.
 */
export type UnsavedDeck =
  | { kind: "build"; commanders: CardSummary[]; name: string | null; build: ReadyBuild }
  | { kind: "deck"; commanders: CardSummary[]; name: string | null; deck: SavedDeck; build: ReadyBuild | null };

/** Where an unsaved deck is carried on with, as it was left: the built deck's page, or the round it was taken into. */
export const unsavedDeckHref = (unsaved: UnsavedDeck): string =>
  unsaved.kind === "build" ? `${BUILD_DECK_HREF}?${RESUME_PARAM}=${RESUME_BUILD}` : `${UPGRADE_DECK_HREF}?${RESUME_PARAM}=${RESUME_DECK}`;

export function readUnsavedDeck(): UnsavedDeck | null {
  const build = loadBuiltDeck();
  const stored = peekSavedDeck();
  const deck = stored && !stored.accountCode && stored.commanders && stored.deck ? stored : null;
  if (build && (!deck || build.savedAt >= (deck.savedAt ?? 0))) {
    return { kind: "build", commanders: build.request.commanders, name: build.request.savedAs?.name ?? null, build };
  }
  if (!deck?.commanders) return null;
  const began = build && sameCommanders(idsOf(build.request.commanders), idsOf(deck.commanders)) ? build : null;
  return { kind: "deck", commanders: deck.commanders, name: deck.deckName ?? null, deck, build: began };
}
