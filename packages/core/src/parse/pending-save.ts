import type { ActionsApi, Bracket, CardId, DeckBudget, DeckId, DeckInput, DeckPrinting, StatChoices } from '../contract';
import { deckBudgetSchema, deckIdSchema, statChoicesSchema } from '../contract/schemas';
import { isDeckPlacement, type DeckPlacement } from '../journey/app-placed';
import { makeDeckId } from '../journey/new-deck';

/** A new deck waiting to be saved: what a save sends, and what a browser keeps while a signed-out player signs in. */
export interface PendingSave {
  /** The new deck's id, made with it: the save sent again, or finished in two tabs, makes one deck. */
  deckId: DeckId;
  name: string;
  deck: DeckInput;
  /** Who can see the deck once it is saved. Every save of a new deck says so, and sign-in must not change it. */
  isPublic: boolean;
  /** The bracket the player chose; null leaves it estimated. */
  bracket: Bracket | null;
  /** The deck the player brought, when the tool changed it. */
  original?: DeckInput | undefined;
  /** The player's choices for Deck stats lines, saved with the deck. */
  statChoices?: StatChoices | undefined;
  /** The player's budget (T091), saved with the deck for its owner. */
  budget?: DeckBudget | undefined;
  /** The Tournament (cEDH) switch (v49), saved with the deck. */
  competitive?: boolean | undefined;
  /** The printings the decklist names (v51), saved with the deck. */
  printings?: DeckPrinting[] | undefined;
  /** Who placed the deck's cards (T135), saved with the deck. */
  placement?: DeckPlacement | undefined;
  /** Its commander was picked from Discover: for the count of saved decks only, never sent with the save. */
  fromDiscovery?: boolean | undefined;
}

/** A sign-in abandoned for longer than this is not picked up later out of nowhere. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The save as text for the browser's storage. */
export const writePendingSave = (save: PendingSave, now: number): string => JSON.stringify({ ...save, savedAt: now });

const isDeck = (value: unknown): value is DeckInput => {
  const v = value as Partial<DeckInput> | null;
  return (
    typeof v === 'object' &&
    v !== null &&
    Array.isArray(v.commanders) &&
    v.commanders.every((id: unknown) => Number.isInteger(id)) &&
    Array.isArray(v.cards)
  );
};

/** The stored save, or null when it is missing, malformed or too old. One kept without an id gets one here. */
export function readPendingSave(stored: string | null, now: number, makeId: () => DeckId = makeDeckId): PendingSave | null {
  let v: (Omit<PendingSave, 'deckId'> & { deckId?: unknown; savedAt?: number }) | null;
  try {
    v = JSON.parse(stored ?? 'null') as typeof v;
  } catch {
    return null;
  }
  if (!v || typeof v.name !== 'string' || !isDeck(v.deck) || typeof v.savedAt !== 'number') return null;
  if (now - v.savedAt > MAX_AGE_MS) return null;
  const kept = deckIdSchema.safeParse(v.deckId);
  return {
    deckId: kept.success ? kept.data : makeId(),
    name: v.name,
    deck: { commanders: v.deck.commanders as CardId[], cards: v.deck.cards },
    // A save kept before the choice existed was always public. Anything unreadable stays hidden.
    isPublic: v.isPublic === undefined || v.isPublic === true,
    bracket: v.bracket ?? null,
    ...(v.original && isDeck(v.original) ? { original: v.original } : {}),
    ...(v.statChoices !== undefined && statChoicesSchema.safeParse(v.statChoices).success ? { statChoices: v.statChoices } : {}),
    ...(v.budget !== undefined && deckBudgetSchema.safeParse(v.budget).success ? { budget: v.budget } : {}),
    ...(v.competitive === true ? { competitive: true } : {}),
    // Checked by the save's own schema; a malformed list here is dropped rather than failing the save.
    ...(Array.isArray(v.printings) ? { printings: v.printings } : {}),
    ...(isDeckPlacement(v.placement) ? { placement: v.placement } : {}),
    ...(v.fromDiscovery === true ? { fromDiscovery: true } : {}),
  };
}

/** What `saveDeck` is sent for a new deck, the same whether it is saved at once or after sign-in. */
export function pendingSaveInput(save: PendingSave): Parameters<ActionsApi['saveDeck']>[0] {
  const { deckId, name, deck, isPublic, bracket, original, statChoices, budget, competitive, printings, placement } = save;
  return {
    deckId,
    isNew: true,
    name,
    deck,
    isPublic,
    ...(bracket === null ? {} : { bracket }),
    ...(original ? { original } : {}),
    ...(statChoices ? { statChoices } : {}),
    ...(budget ? { budget } : {}),
    // A new deck starts off, so only an on switch needs sending.
    ...(competitive ? { competitive: true } : {}),
    ...(printings ? { printings } : {}),
    ...placement,
  };
}
