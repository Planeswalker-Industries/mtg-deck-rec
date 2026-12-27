"use client";

import { Globe, Lock } from "lucide-react";
import type { DeckId } from "@mtg/core/contract";
import { HintLabel } from "@/components/ui/hint-label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { getApis } from "@/lib/api/client";
import { DeckToggle } from "./deck-toggle";

/** Why the owner can't make a deck private once another player built or copied it (T110). */
const LOCKED_FOR_OWNER = "If another user builds your deck, it stays public. Make a copy to keep a private version for yourself.";

/** Why a player who doesn't own the deck can't change who sees it (owner's wording, 2026-12-01). */
const LOCKED_FOR_OTHERS =
  "This is another user's deck. Make a copy to list a version of your own or build it yourself and add it to your collection!";

const WHO_CAN_SEE = "Who can see this deck";
const whoCanSee = (isPublic: boolean) => (isPublic ? "Anyone with the link can see this deck" : "Only you can see this deck");

/** Hiding a deck does not take it out of the play rates. Both controls below say so, in these words. */
const COUNTS_EITHER_WAY = (
  <>
    This controls the deck&rsquo;s page. Either way, once the deck is complete (100 cards, a legal commander, every card in its colors), the
    cards you run count toward how often cards are played with your commander, which is what the recommendations are built from.
  </>
);

/** Who will see a deck that isn't saved yet: Public or Private, what the one chosen means, and the whole of it behind the label. */
export function VisibilityChoice({ isPublic, onChange }: { isPublic: boolean; onChange: (isPublic: boolean) => void }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <HintLabel title={whoCanSee(isPublic)} explanation={COUNTS_EITHER_WAY}>
        {WHO_CAN_SEE}
      </HintLabel>
      <SegmentedControl
        label={WHO_CAN_SEE}
        fill
        options={[
          { value: true, label: "Public", icon: Globe },
          { value: false, label: "Private", icon: Lock },
        ]}
        value={isPublic}
        onChange={onChange}
      />
      <p role="status" className="text-sm text-muted-foreground">
        {whoCanSee(isPublic)}
        {isPublic ? "." : ", but its cards still count toward play rates."}
      </p>
    </div>
  );
}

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
      helpLabel={WHO_CAN_SEE}
      helpTitle={whoCanSee}
      help={COUNTS_EITHER_WAY}
    />
  );
}
