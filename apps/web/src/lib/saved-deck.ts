import type { Bracket, CardSummary, DeckBudget, DeckInput, StatChoices } from "@mtg/core/contract";
import {
  identityWith,
  makeDeckId,
  mayBeOf,
  NO_PLACEMENT,
  resumedRound,
  sameDeck,
  type DeckDraft,
  type DeckPlacement,
  type DraftSettings,
  type JourneyState,
  type OpenedDeck,
  type StoredRound,
} from "@mtg/core/journey";
import { MAX_DECKLIST_CHARS } from "@mtg/core/schemas";
import { displayName } from "@/lib/cards";
import { changeDrafts, currentDrafts, holdDraft } from "@/lib/draft-store";
import type { ImportedFrom } from "@/lib/read-decklist";

/*
 * The pasted draft (`draft-store.ts`) as the deck tool reads and writes it: a whole remembered deck at a time, and its
 * round apart from it.
 */

/** The deck from the player's last visit, kept in this browser only, so the tool opens where they left off. */
export interface SavedDeck {
  text: string;
  bracketOverride: Bracket | null;
  importedFrom: ImportedFrom | null;
  /** The deck's commanders by name; null while its list names none. */
  commanderName?: string | null;
  /** A name the player gave a deck not saved to an account yet; null keeps the commanders' names. */
  deckName?: string | null;
  /**
   * False once the player chose Private in the Save sheet for a deck not saved yet (a sign-in not finished): the sheet
   * opens on it again, and no save of this deck makes it public by default.
   */
  isPublic?: boolean;
  /** The player's choices for Deck stats lines (ignore, or allow buying), until the deck is saved to an account. */
  statChoices?: StatChoices;
  /** The player's budget (T091), until the deck is saved to an account. */
  budget?: DeckBudget;
  /** The Tournament (cEDH) switch (v49), read only at bracket 5. */
  competitive?: boolean;
  /** Who placed the deck's cards (T135), as the tool knew when it was remembered. */
  placement?: DeckPlacement;
  /**
   * The account deck this one is, once saved there or opened from there; absent for a deck only this browser holds.
   * A fresh visit to the paste screen offers back only a deck without one: a saved deck waits in My decks.
   */
  accountCode?: string;
  /**
   * The deck as it was read, and its commanders as cards: what Home shows an unsaved deck with. Absent for a list whose
   * lines didn't all match a card.
   */
  deck?: DeckInput;
  commanders?: CardSummary[];
}

/** The remembered deck for the tool, which works on it from here on. */
export function loadSavedDeck(): SavedDeck | null {
  const { pasted, built } = currentDrafts();
  // A build whose round was under way before there were drafts: that round's page asks for the deck here.
  const draft = pasted ?? (built?.round ? built : null);
  if (!draft) return null;
  holdDraft(draft === pasted ? "pasted" : "built");
  const { text, bracket, importedFrom, commanders, name, isPrivate, statChoices, budget, competitive, placement, account, deck } = draft;
  return {
    text,
    bracketOverride: bracket,
    importedFrom,
    commanderName: commanders.length > 0 ? commanders.map(displayName).join(" and ") : null,
    deckName: name,
    statChoices,
    ...(budget ? { budget } : {}),
    competitive,
    placement,
    ...(account && account.state !== "behind" ? { accountCode: account.code } : {}),
    ...(isPrivate ? { isPublic: false } : {}),
    ...(deck ? { deck } : {}),
    ...(commanders.length > 0 ? { commanders: [...commanders] } : {}),
  };
}

/** Which deck a remembered one is: the draft it goes on from, the build it is a copy of, or a new one. */
function identityOf(deck: SavedDeck): Pick<DeckDraft, "deckId" | "account" | "keptFor"> {
  const { built, pasted } = currentDrafts();
  const cards = deck.deck ?? null;
  if (deck.accountCode !== undefined) return openIn(pasted, deck.accountCode);
  if (built && deck.importedFrom === null && sameDeck(built.deck, cards)) return identityWith(built, cards, makeDeckId());
  // An account deck that was open and isn't any more was let go of: what comes now is another deck.
  if (pasted && pasted.account?.state !== "open" && mayBeOf(pasted, deck.commanders ?? []))
    return identityWith(pasted, cards, makeDeckId());
  return { deckId: makeDeckId(), account: null, keptFor: null };
}

/** The draft as the account deck with this code, which every change is written to. The tool names the deck by its code alone. */
function openIn(held: DeckDraft | null, code: string): Pick<DeckDraft, "deckId" | "account" | "keptFor"> {
  const same = held?.account?.code === code ? held : null;
  return { deckId: same?.deckId ?? makeDeckId(), account: { code, name: same?.account?.name ?? null, state: "open" }, keptFor: null };
}

export function saveDeck(deck: SavedDeck): void {
  if (deck.text.length > MAX_DECKLIST_CHARS) return;
  const { pasted } = currentDrafts();
  const draft: DeckDraft = {
    ...identityOf(deck),
    version: 0,
    listings: 0,
    text: deck.text,
    importedFrom: deck.importedFrom,
    deck: deck.deck ?? null,
    commanders: deck.commanders ?? [],
    build: null,
    bracket: deck.bracketOverride,
    competitive: deck.competitive ?? false,
    budget: deck.budget ?? null,
    statChoices: deck.statChoices ?? {},
    name: deck.deckName ?? null,
    isPrivate: deck.isPublic === false,
    placement: deck.placement ?? NO_PLACEMENT,
    // The round on the deck being read again; whether it is this deck's is asked when it is picked up (`loadJourney`).
    round: pasted?.round ?? null,
    changedAt: Date.now(),
  };
  changeDrafts({ type: "put", slot: "pasted", draft });
}

/**
 * Keeps a bracket choice, the Tournament switch, a deck name, the stat choices, the budget or the account deck for the
 * saved deck, if there is one.
 */
export function updateSavedDeck(
  changes: Partial<Pick<SavedDeck, "bracketOverride" | "competitive" | "deckName" | "isPublic" | "statChoices" | "budget" | "accountCode">>,
): void {
  const { pasted } = currentDrafts();
  if (!pasted) return;
  const settings: Partial<DraftSettings> = {
    ...(changes.bracketOverride === undefined ? {} : { bracket: changes.bracketOverride }),
    ...(changes.competitive === undefined ? {} : { competitive: changes.competitive }),
    ...(changes.statChoices === undefined ? {} : { statChoices: changes.statChoices }),
    // Undefined takes the budget away.
    ...("budget" in changes ? { budget: changes.budget ?? null } : {}),
  };
  if (Object.keys(settings).length > 0) changeDrafts({ type: "set", slot: "pasted", settings });
  const { deckName: name = pasted.name, isPublic } = changes;
  changeDrafts({ type: "named", slot: "pasted", name, isPrivate: isPublic === undefined ? pasted.isPrivate : !isPublic });
  const held = currentDrafts().pasted;
  if (changes.accountCode !== undefined && held) {
    changeDrafts({ type: "put", slot: "pasted", draft: { ...held, ...openIn(held, changes.accountCode), changedAt: Date.now() } });
  }
}

/**
 * Keeps the round's choices with the deck they are made on, so a refresh or a saved deck opened again can pick the round up.
 * The draft itself says which account deck that is.
 */
export function saveJourney({ state, bracket }: StoredRound): void {
  changeDrafts({ type: "round", slot: "pasted", state, bracket });
}

/** The kept round to carry on with for the deck being opened, or null when none was kept for it (`resumedRound`). */
export function loadJourney(deck: OpenedDeck): JourneyState | null {
  const { pasted, built } = currentDrafts();
  for (const draft of [pasted, built]) {
    const state = draft?.round && resumedRound(draft.round, deck);
    if (state) return state;
  }
  return null;
}
