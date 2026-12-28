"use client";

import { useRef, useState } from "react";
import type { Route } from "next";
import type { Bracket, DeckBudget, DeckId, DeckInput, StatChoices } from "@mtg/core/contract";
import {
  IDLE_SAVE_MENU,
  boughtDeck,
  earlierDeck,
  inTurns,
  keptDeck,
  newDeckFor,
  placementOf,
  saveMenuReducer,
  type DeckPlacement,
  type DraftSlot,
  type NewDeck,
  type SaveMenuAction,
} from "@mtg/core/journey";
import type { PendingSave } from "@mtg/core/parse";
import { MAX_DECK_NAME_CHARS } from "@mtg/core/schemas";
import type { BuySaveState } from "@/components/decks/buy-buttons";
import type { SavedFromSheet } from "@/components/decks/save-deck-sheet";
import { getApis } from "@/lib/api/client";
import { DECK_SAVED_PARAM, DECK_SAVED_VALUE } from "@/lib/constants";
import { changeDrafts } from "@/lib/draft-store";
import type { DeckJourney } from "./journey/use-deck-journey";
import type { DeckTool } from "./use-deck-tool";

/** What became of Buy's save of a new deck, and the commanders it was for. */
type BuySave = { commanders: string } & ({ status: "saving" } | { status: "saved"; code: string } | { status: "error"; message: string });

/** The deck a Buy saves, but for its name and id. */
export interface DeckForBuy {
  deck: DeckInput;
  isPublic?: boolean;
  bracket?: Bracket;
  competitive?: boolean;
  original: DeckInput;
  statChoices: StatChoices;
  budget?: DeckBudget;
  placement: DeckPlacement;
}

/** A saved deck's deckbuilder. The commander segment of its address is decoration: the code finds the deck. */
export const editorUrl = (code: string, slug?: string) => `/decks/${slug ?? "deck"}/${code}/edit` as Route;
/** A saved deck's own page, where a save lands (owner, 2026-11-25) and says it is saved. */
export const savedDeckUrl = (code: string, slug?: string) =>
  `/decks/${slug ?? "deck"}/${code}?${DECK_SAVED_PARAM}=${DECK_SAVED_VALUE}` as Route;

/**
 * What the deck tool's pages save: the new deck Buy (signed in, no deck open) or the Save sheet makes, on the built deck's
 * page or in its round, both the same one; and where the open saved deck's Save menu stands.
 */
export function useDeckSaves({ tool, journey, signedIn }: { tool: DeckTool; journey: DeckJourney; signedIn: boolean }) {
  /** For handlers: each save of it waits its turn (`inTurn`), then reads what the one before it left here. */
  const newDeck = useRef<NewDeck | null>(null);
  const [inTurn] = useState(inTurns);
  /** The deck a save of these cards goes into, remembered for the next one. `slot`: the draft they are. */
  const saveInto = (deck: DeckInput, slot: DraftSlot) =>
    (newDeck.current = newDeckFor(newDeck.current, deck, () => tool.draftIdFor(slot, deck)));
  /** What became of the newest Buy's save. */
  const [buySave, setBuySave] = useState<BuySave | null>(null);
  const buyPresses = useRef(0);
  /** Why the save a player signed in for failed, until they save the deck another way. */
  const [returnError, setReturnError] = useState<string | null>(null);

  /**
   * The open saved deck's Save menu: Save changes or Save as copy, one at a time. The open deck's own auto-saves are apart
   * from it (`tool.openDeck`), as they may run while a copy is made.
   */
  const [menu, setMenu] = useState(IDLE_SAVE_MENU);
  const sendMenu = (action: SaveMenuAction) => setMenu((now) => saveMenuReducer(now, action));
  const [menuRound, setMenuRound] = useState(tool.round);
  if (menuRound !== tool.round) {
    setMenuRound(tool.round);
    sendMenu({ type: "newRound" });
  }

  /** The same as Buy says it, for the commanders it saved: another deck's Buy shows nothing. */
  function buySaveFor(commanders: string, slug?: string): BuySaveState {
    if (buySave?.commanders !== commanders) return { status: "idle" };
    return buySave.status === "saved" ? { status: "saved", href: editorUrl(buySave.code, slug) } : buySave;
  }

  /**
   * Who placed the cards of the round's deck (T135): what the tool knew before the round, with the round's own moves.
   * For saves in event handlers; the deck tool's every save sends it.
   */
  function roundPlacement(): DeckPlacement {
    const carried = tool.carriedPlacement();
    return journey.state ? placementOf(journey.state, carried) : carried;
  }

  /**
   * Buy's save (T102), for a signed-in player as the cart opens (owner, 2026-11-18): a new deck, public as every new deck
   * is, or the one an earlier Buy saved for the same commanders, keeping its name. Signed out, nothing is saved.
   */
  async function writeBuyDeck(slot: DraftSlot, commanders: string, fallbackName: string, fields: DeckForBuy) {
    if (!signedIn) return;
    const press = ++buyPresses.current;
    setBuySave({ commanders, status: "saving" });
    const { placement, ...rest } = fields;
    const result = await inTurn(async () => {
      const { deckId, saved } = saveInto(fields.deck, slot);
      const name = saved?.name ?? fallbackName.slice(0, MAX_DECK_NAME_CHARS);
      const answer = await getApis().actions.saveDeck({
        deckId,
        // Once this page knows it is in My decks, a Buy is an edit of it, which never changes who can see it: the player
        // may have since.
        ...(saved ? {} : { isNew: true }),
        name,
        isPublic: true,
        ...rest,
        ...placement,
      });
      if (answer.ok) newDeck.current = boughtDeck(newDeck.current, deckId, { ...answer.data, name });
      return answer;
    });
    if (buyPresses.current !== press) return;
    setBuySave(
      result.ok ? { commanders, status: "saved", code: result.data.code } : { commanders, status: "error", message: result.error.message },
    );
  }

  /** A deck the player kept, by the Save sheet or through sign-in: it takes only these cards again. */
  function keep(deck: DeckInput, deckId: DeckId, saved: NewDeck["saved"]) {
    newDeck.current = keptDeck(deck, deckId, saved);
    changeDrafts({ type: "kept", deckId, deck });
  }

  return {
    inTurn,
    saveInto,
    /** What My decks calls the deck a save of these cards goes into, and its code there; null before a save landed. */
    earlierSave: (deck: DeckInput | null | undefined) => (deck ? (earlierDeck(newDeck.current, deck)?.saved ?? null) : null),
    buySaveFor,
    writeBuyDeck,
    roundPlacement,
    menu,
    sendMenu,
    /**
     * Sent to sign in: a player who never finishes is offered the deck back, with the name they typed and, above all, their
     * choice of Private, so the sheet never comes back set to Public. The deck itself is in this browser already. Signing in
     * finishes the save, perhaps in another tab: another build here must not go into its deck.
     */
    keptForSignIn({ deckId, deck, name, isPublic }: PendingSave, slot: DraftSlot) {
      tool.keepSaveChoice(slot, name, isPublic);
      keep(deck, deckId, null);
    },
    /** The Save sheet's save landed. What Buy says stays true only of the deck its save went into. */
    keptBySheet({ deckId, name, code }: SavedFromSheet, deck: DeckInput) {
      keep(deck, deckId, { name, code });
      setReturnError(null);
      setBuySave((buy) => (buy?.status === "saved" && buy.code === code ? buy : null));
    },
    /** A save finished after sign-in. */
    keptAfterSignIn({ deck, name }: PendingSave, { deckId, code }: { deckId: DeckId; code: string }) {
      newDeck.current = keptDeck(deck, deckId, { name, code });
    },
    returnError,
    /** The save after sign-in failed. The deck is still this browser's draft, to be saved again. */
    lostAfterSignIn: setReturnError,
  };
}

export type DeckSaves = ReturnType<typeof useDeckSaves>;
