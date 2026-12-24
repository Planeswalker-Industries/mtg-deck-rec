"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ArrowRight } from "lucide-react";
import { decksToOffer, NEW_CARD_SWAP_TARGETS, type NewCards, type NewCardSwap } from "@mtg/core/collection";
import type { SavedDeckSummary } from "@mtg/core/contract";
import { swapMatchLabel } from "@mtg/core/scoring";
import { listMyDecksAction } from "@/app/decks/actions";
import { FlippableCardImage } from "@/components/cards/flippable-card-image";
import { TopDeckCredit } from "@/components/deck/topdeck-credit";
import { Button, buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { callAction } from "@/lib/api/call-action";
import { displayName } from "@/lib/cards";
import { reportClientError } from "@/lib/client-error-report";
import { LABEL_TITLE, SUBSECTION_TITLE } from "@/lib/constants";
import { cutReasonShortLabel, jobLabels } from "@/lib/labels";
import { checkDeckForNewCards, type NewCardCheck } from "@/lib/new-card-check";

/**
 * After cards are added to a saved collection: the player's decks, each checked against the new cards only when they
 * ask. Renders nothing for a player with no saved deck.
 */
export function NewCardDecks({ newCards }: { newCards: NewCards }) {
  const [decks, setDecks] = useState<SavedDeckSummary[] | "loading" | "failed">("loading");

  /** Counts the player's retries, each of which reads the list again. */
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void callAction(() => listMyDecksAction()).then((result) => {
      if (current) setDecks(result.ok ? decksToOffer(result.data) : "failed");
    });
    return () => {
      current = false;
    };
  }, [attempt]);

  if (decks === "loading" || (decks !== "failed" && decks.length === 0)) return null;
  return (
    <section aria-labelledby="new-card-decks" className="flex flex-col gap-3 border-t border-seam pt-4 text-foreground">
      <h2 id="new-card-decks" className={SUBSECTION_TITLE}>
        Could your new cards improve your decks?
      </h2>
      {decks === "failed" ? (
        <div className="flex flex-wrap items-center gap-2">
          <ErrorText>Couldn&apos;t load your decks.</ErrorText>
          <Button type="button" size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            A check compares the cards you just added with up to {NEW_CARD_SWAP_TARGETS} of a deck&apos;s weakest cards, not the whole deck.
          </p>
          <ul className="flex flex-col">
            {decks.map((deck) => (
              <DeckCheck key={deck.id} deck={deck} newCards={newCards} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

type CheckState = { status: "idle" } | { status: "checking" } | NewCardCheck;

function DeckCheck({ deck, newCards }: { deck: SavedDeckSummary; newCards: NewCards }) {
  const [check, setCheck] = useState<CheckState>({ status: "idle" });
  const commanders = deck.commanderKey.commanders.map(displayName).join(" and ");

  async function run() {
    setCheck({ status: "checking" });
    try {
      setCheck(await checkDeckForNewCards(deck, newCards));
    } catch (error) {
      reportClientError("collection.newCards", error, { context: { newCards: newCards.copies.size } });
      setCheck({ status: "failed", message: "Couldn't check this deck. Try again." });
    }
  }

  return (
    <li className="flex flex-col gap-3 border-t border-seam py-3 first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className={LABEL_TITLE}>{deck.name}</h3>
          <p className="text-xs text-muted-foreground">
            {deck.isBuilt && "Built · "}
            {commanders}
          </p>
        </div>
        {(check.status === "idle" || check.status === "checking") && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={check.status === "checking"}
            onClick={() => void run()}
            aria-label={`Check this deck: ${deck.name}`}
          >
            {check.status === "checking" ? "Checking…" : "Check this deck"}
          </Button>
        )}
      </div>
      <div aria-live="polite" className="flex flex-col gap-3 empty:hidden">
        {(check.status === "failed" || check.status === "limited") && (
          <div className="flex flex-wrap items-center gap-2">
            <ErrorText>{check.message}</ErrorText>
            <Button type="button" size="sm" variant="outline" onClick={() => void run()}>
              Try again
            </Button>
          </div>
        )}
        {check.status === "done" && (
          <>
            {check.swaps.length === 0 ? (
              <p className="text-sm">
                {check.compared === 0
                  ? "We found no weak cards in this deck to compare."
                  : "None of your new cards looks like a replacement for the weak cards we checked."}
              </p>
            ) : (
              <>
                <ul className="flex flex-col gap-4">
                  {check.swaps.map((swap) => (
                    <Swap key={swap.out.id} swap={swap} />
                  ))}
                </ul>
                <div>
                  <Link href={`/upgrade?deck=${encodeURIComponent(deck.code)}` as Route} className={buttonVariants({ variant: "outline" })}>
                    Open in Upgrade
                  </Link>
                </div>
              </>
            )}
            {check.tournament && <TopDeckCredit />}
          </>
        )}
      </div>
    </li>
  );
}

function Swap({ swap }: { swap: NewCardSwap }) {
  const { out, outReasons, playedMore } = swap;
  const incoming = swap.in;
  const jobs = jobLabels(incoming.matchedTags);
  // A looser rung of the swap ladder says which one it is; a tag match names the jobs the two share.
  const reason = swapMatchLabel(incoming, out) ?? (jobs.length > 0 ? `Does the same job: ${jobs.join(", ")}` : null);
  // Without play data the ranking treats the card as a typical one, so the player is told there is none to go on.
  const unknown = !incoming.corpus || incoming.corpus.limited;
  return (
    <li className="flex items-start gap-3">
      <div className="flex shrink-0 items-center gap-1.5">
        <div className="w-16 sm:w-20">
          <FlippableCardImage card={out} zoomable sizes="80px" className="opacity-75 saturate-50" />
        </div>
        <ArrowRight aria-hidden className="size-4 text-muted-foreground" />
        <div className="w-16 sm:w-20">
          <FlippableCardImage card={incoming.card} zoomable sizes="80px" />
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-1 text-sm">
        <p className="font-bold">
          {displayName(incoming.card)} could replace {displayName(out)}
        </p>
        {reason && <p>{reason}</p>}
        {outReasons.length > 0 && (
          <p className="text-muted-foreground">
            {displayName(out)}: {outReasons.map((r) => cutReasonShortLabel[r]).join(", ")}
          </p>
        )}
        {playedMore && <p className="text-muted-foreground">Played more often with this commander</p>}
        {unknown && <p className="text-muted-foreground">Little play data for {displayName(incoming.card)} yet</p>}
      </div>
    </li>
  );
}
