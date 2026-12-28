"use client";

import { useRouter } from "next/navigation";
import type { DraftSlot } from "@mtg/core/journey";
import { SaveDeckSheet, type SavedFromSheet, type SheetDeck } from "@/components/decks/save-deck-sheet";
import { leaveSheet } from "@/lib/close-on-back";
import { useDeckSession } from "./deck-session";
import { savedDeckUrl } from "./use-deck-saves";

/** What the sheet opens on: a name the player gave the deck, or its commanders', and their choice of Private. */
export interface SheetStart {
  name: string;
  isPrivate: boolean;
}

/** The Save sheet over a deck tool page, for a deck that isn't saved yet. The save landed, the player goes to the deck's page. */
export function NewDeckSheet({
  start,
  slot,
  slug,
  returnTo,
  read,
  onSaved,
  onClose,
}: {
  start: SheetStart;
  /** The draft the deck is. */
  slot: DraftSlot;
  /** The commander's, for the deck's address. */
  slug: string | undefined;
  /** The page it is over, which finishes the save of a player sent to sign in. */
  returnTo: () => string;
  /** The deck to save, read as Save is pressed; null if the page no longer holds one. */
  read: () => SheetDeck | null;
  onSaved?: (saved: SavedFromSheet, written: SheetDeck) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const { source, saves } = useDeckSession();
  return (
    <SaveDeckSheet
      read={read}
      defaultName={start.name}
      defaultPrivate={start.isPrivate}
      collection={source}
      saveInTurn={saves.inTurn}
      deckIdFor={(deck) => saves.saveInto(deck, slot).deckId}
      onSaved={(saved, written) => {
        saves.keptBySheet(saved, written.deck);
        onSaved?.(saved, written);
        leaveSheet(router, savedDeckUrl(saved.code, slug));
        onClose();
      }}
      returnTo={returnTo}
      onSignIn={(save) => saves.keptForSignIn(save, slot)}
      onClose={onClose}
    />
  );
}
