"use client";

import type { DeckId } from "@mtg/core/contract";
import { getApis } from "@/lib/api/client";
import { DeckToggle } from "./deck-toggle";

/** Why the owner can't make a deck private once another player built or copied it (T110). */
const LOCKED_FOR_OWNER = "If another user builds your deck, it stays public. Make a copy to keep a private version for yourself.";

/** Why a player who doesn't own the deck can't change who sees it (owner's wording, 2026-12-01). */
const LOCKED_FOR_OTHERS =
  "This is another user's deck. Make a copy to list a version of your own or build it yourself and add it to your collection!";

/**
 * Shows or hides the deck's page: a small "Public" switch, with the full explanation behind its label.
 *
 * The wording is load-bearing: hiding a deck does **not** take it out of the play-rate aggregates, and the control
 * has to say so rather than let "private" imply more than it delivers. It also says which decks count at all: a
 * complete one (the collator's corpus rule: 100 cards, a legal commander, every card inside its colours).
 *
 * Locked (dimmed, disabled) for the owner while another player has a copy of the deck, and always for anyone
 * else signed in.
 */
export function DeckVisibility({
  deckId,
  isPublic,
  lock,
}: {
  deckId: DeckId;
  isPublic: boolean;
  /** "owner": another player has a copy of it; "other": the viewer doesn't own it. */
  lock?: "owner" | "other";
}) {
  return (
    <DeckToggle
      id="deck-public"
      label="Public"
      checked={isPublic}
      locked={lock === "owner" ? LOCKED_FOR_OWNER : lock === "other" ? LOCKED_FOR_OTHERS : undefined}
      onSave={async (next) => {
        const result = await getApis().actions.setDeckVisibility({ deckId, isPublic: next });
        return result.ok ? null : result.error.message;
      }}
      helpLabel="Who can see this deck"
      helpTitle={(on) => (on ? "Anyone with the link can see this deck" : "Only you can see this deck")}
      help={
        <>
          This controls the deck&rsquo;s page. Either way, once the deck is complete (100 cards, a legal commander, every card in its
          colours), the cards you run count toward how often cards are played with your commander, which is what the recommendations are
          built from.
        </>
      }
    />
  );
}
