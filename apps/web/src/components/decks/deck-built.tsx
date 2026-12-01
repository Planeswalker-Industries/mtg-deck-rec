"use client";

import Link from "next/link";
import type { DeckId } from "@mtg/core/contract";
import { getApis } from "@/lib/api/client";
import { TEXT_LINK } from "@/lib/constants";
import { DeckToggle } from "./deck-toggle";

/**
 * Marks a saved deck's cards as in use by that deck: a small "Built" switch, explained behind its label. For the owner
 * it's the deck's own flag; for anyone else signed in it's their mark, which lists the deck in their decks without
 * copying it.
 */
export function DeckBuilt({ deckId, isBuilt, isOwner }: { deckId: DeckId; isBuilt: boolean; isOwner: boolean }) {
  return (
    <DeckToggle
      id="deck-built"
      label="Built"
      checked={isBuilt}
      onSave={async (next) => {
        const result = await getApis().actions.setDeckBuilt({ deckId, isBuilt: next });
        return result.ok ? null : result.error.message;
      }}
      helpLabel="What Built means"
      helpTitle={(on) => (on ? "You've built this deck" : "You haven't built this deck")}
      help={
        isOwner ? (
          <>When it&apos;s on, this deck&apos;s cards count as in use: other decks won&apos;t be suggested them as free copies.</>
        ) : (
          <>
            When it&apos;s on, this deck will show up in{" "}
            <Link href="/decks" className={TEXT_LINK}>
              My Decks
            </Link>{" "}
            and its cards count as IN USE for your Collection.
          </>
        )
      }
    />
  );
}
