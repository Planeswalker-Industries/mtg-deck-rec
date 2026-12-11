"use client";

import { useEffect, useState } from "react";
import type { CardId, CardSummary, DeckIssue } from "@mtg/core/contract";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { usePartnerSet } from "@/components/deckbuilder/use-partner-set";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { displayName } from "@/lib/cards";
import { SECTION_TITLE } from "@/lib/constants";

/** The partner search reads the whole catalog, so the picker asks it without the collection setting. */
const ANY_OWNERSHIP_KEY = "any";

/**
 * Asks which of the deck's own cards lead it, when its list names no commander we can play (T138): none, one that
 * can't lead (a list led by Sol Ring), or a pair that can't share the zone. Recommendations wait until it is answered.
 * A commander that can partner then offers the deck's cards that pair with it; with none in the deck it moves on.
 */
export function CommanderPick({
  candidates,
  issues,
  onPick,
  onEditList,
}: {
  /** The deck's cards that can be a commander (`DeckAnalysis.commanderCandidates`), Backgrounds included. */
  candidates: readonly CardSummary[];
  issues: readonly DeckIssue[];
  onPick: (commanders: CardId[]) => Promise<void>;
  onEditList: () => void;
}) {
  const [first, setFirst] = useState<CardSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const partnerSet = usePartnerSet(first ?? undefined, undefined, ANY_OWNERSHIP_KEY);
  const partners = first ? candidates.filter((c) => c.id !== first.id && partnerSet.ids.has(c.id)) : [];
  // A Background leads only beside a Choose a Background commander, so it is offered as the second pick alone.
  const leaders = candidates.filter((c) => c.partner !== "background");

  async function pick(commanders: CardId[]) {
    setBusy(true);
    await onPick(commanders);
    setBusy(false);
  }

  function choose(card: CardSummary) {
    if (card.partner === undefined) void pick([card.id]);
    else setFirst(card);
  }

  // A commander that can partner but has no partner in the deck needs no second step: the status below stays up while
  // the deck is read with it alone.
  const noPartners = first !== null && partnerSet.ready && partners.length === 0;
  useEffect(() => {
    if (noPartners && first) void onPick([first.id]);
    // Runs once the search has answered for this commander.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noPartners]);

  // Why the deck needs a pick: the issue naming the card or pair, or plainly that the list names none.
  const why =
    issues.find((i) => i.code === "INVALID_COMMANDER" || i.code === "INVALID_PARTNER_PAIR")?.message ?? "Your list doesn't name one.";

  if (busy || (first && !partnerSet.ready) || noPartners) {
    return (
      <Sheet aria-labelledby="commander-pick-heading">
        <h2 id="commander-pick-heading" className={SECTION_TITLE}>
          Pick your commander
        </h2>
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          {busy || noPartners ? "Reading your deck…" : "Looking for partners in your deck…"}
        </p>
      </Sheet>
    );
  }

  if (first) {
    return (
      <Sheet aria-labelledby="commander-pick-heading" className="flex flex-col gap-3">
        <h2 id="commander-pick-heading" className={SECTION_TITLE}>
          Add a partner?
        </h2>
        <p className="text-sm">{displayName(first)} can share the command zone with one of these.</p>
        <PocketGrid
          zoomable
          label="Partners in your deck"
          items={partners.map((card) => ({ card }))}
          onSelect={(card) => void pick([first.id, card.id])}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => void pick([first.id])}>
            No partner
          </Button>
          <Button type="button" variant="ghost" onClick={() => setFirst(null)}>
            Back
          </Button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet aria-labelledby="commander-pick-heading" className="flex flex-col gap-3">
      <h2 id="commander-pick-heading" className={SECTION_TITLE}>
        Pick your commander
      </h2>
      {leaders.length > 0 ? (
        <>
          <p className="text-sm">{why} Tap the card that leads this deck.</p>
          <PocketGrid zoomable label="Commanders in your deck" items={leaders.map((card) => ({ card }))} onSelect={choose} />
        </>
      ) : (
        <>
          <p className="text-sm">{why} No card in this list can lead a deck: add your commander to it.</p>
          <div>
            <Button type="button" variant="outline" onClick={onEditList}>
              Edit decklist
            </Button>
          </div>
        </>
      )}
    </Sheet>
  );
}
