"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ArrowRight } from "lucide-react";
import { decksToOffer, gameChangerRoom, NEW_CARD_SWAPS_SHOWN, type NewCards } from "@mtg/core/collection";
import type { SavedDeckSummary } from "@mtg/core/contract";
import { popularityText } from "@mtg/core/journey";
import { keptCards, playedUpgrades, roleSurplus, type PlayedUpgrade } from "@mtg/core/shop";
import { listMyDecksAction } from "@/app/decks/actions";
import { FlippableCardImage } from "@/components/cards/flippable-card-image";
import { DeckSources } from "@/components/cards/deck-sources";
import { useDeckStats } from "@/components/deck/deck-stats/use-deck-stats";
import { Button, buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { callAction } from "@/lib/api/call-action";
import { useCardTagsRequest } from "@/lib/card-tags";
import { commanderShortName, displayName } from "@/lib/cards";
import { reportClientError } from "@/lib/client-error-report";
import { LABEL_TITLE, SUBSECTION_TITLE } from "@/lib/constants";
import { checkDeckForNewCards, type NewCardCheck, type NewCardRead } from "@/lib/new-card-check";

/**
 * After cards are added to a saved collection: the player's decks, each checked against the new cards only when they
 * ask. Renders nothing for a player with no saved deck.
 */
export function NewCardDecks({ newCards, topdeck }: { newCards: NewCards; topdeck: boolean }) {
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
        New cards for your decks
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
          <p className="text-sm text-muted-foreground">Check the cards you just added against a deck.</p>
          <ul className="flex flex-col">
            {decks.map((deck) => (
              <DeckCheck key={deck.id} deck={deck} newCards={newCards} topdeck={topdeck} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

type CheckState = { status: "idle" } | { status: "checking" } | NewCardCheck;

const Checking = () => <p className="text-sm text-muted-foreground">Checking…</p>;

function CheckFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ErrorText>{message}</ErrorText>
      <Button type="button" size="sm" variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function DeckCheck({ deck, newCards, topdeck }: { deck: SavedDeckSummary; newCards: NewCards; topdeck: boolean }) {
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
        {(check.status === "failed" || check.status === "limited") && <CheckFailed message={check.message} onRetry={() => void run()} />}
        {check.status === "read" && (
          <Swaps
            read={check.read}
            code={deck.code}
            commanderName={commanderShortName(deck.commanderKey.commanders) || null}
            topdeck={topdeck}
            onRetry={() => void run()}
          />
        )}
      </div>
    </li>
  );
}

/** Pairs what a check read, as the built page's Optional upgrades pairs its own (`playedUpgrades`), with no total. */
function Swaps({
  read,
  code,
  commanderName,
  topdeck,
  onRetry,
}: {
  read: NewCardRead;
  code: string;
  /** The commander's short name, for whose decks are counted. */
  commanderName: string | null;
  topdeck: boolean;
  onRetry: () => void;
}) {
  const { analysis, entries, bracket, competitive, cuts, incoming, unjudged, noDecks } = read;
  const stats = useDeckStats({ analysis, entries, bracket, competitive });
  // Which cut cards are mass removal, so none is offered as the card to take out.
  const cutIds = useMemo(() => cuts.map((s) => s.card.id), [cuts]);
  const { tagsOf, error: tagsError } = useCardTagsRequest(cutIds);
  const upgrades = useMemo(() => {
    const keep = keptCards(analysis.combos, cuts, tagsOf, analysis.cardRoles);
    if (!keep) return null;
    const limits = analysis.statTargets?.bracketLimits;
    return playedUpgrades({
      incoming,
      cuts,
      deckRoles: analysis.cardRoles,
      surplus: stats ? roleSurplus(stats.stats) : {},
      keep,
      allowGameChanger: limits && gameChangerRoom(bracket, analysis.bracketSignals, limits),
      limit: NEW_CARD_SWAPS_SHOWN,
    }).upgrades;
  }, [analysis, cuts, incoming, bracket, stats, tagsOf]);

  if (tagsError !== null) return <CheckFailed message="Couldn't check this deck. Try again." onRetry={onRetry} />;
  if (!upgrades) return <Checking />;
  return (
    <>
      {upgrades.length === 0 ? (
        <p className="text-sm">
          {cuts.length === 0
            ? "We found no weak cards in this deck to compare."
            : noDecks
              ? "Not enough decks with this commander to compare your new cards yet."
              : "None of your new cards is played much more by decks with this commander than what the deck runs now."}
        </p>
      ) : (
        <ul aria-label="Swaps" className="flex flex-col gap-4">
          {upgrades.map((u) => (
            <Swap key={u.card.id} upgrade={u} commanderName={commanderName} />
          ))}
        </ul>
      )}
      {unjudged > 0 && (
        <p className="text-sm text-muted-foreground">
          {unjudged} of your new cards {unjudged === 1 ? "has" : "have"} too little play data to judge yet.
        </p>
      )}
      {upgrades.length > 0 && (
        <div>
          <Link href={`/upgrade?deck=${encodeURIComponent(code)}` as Route} className={buttonVariants({ variant: "outline" })}>
            Open in Upgrade
          </Link>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        <DeckSources topdeck={topdeck} />
      </p>
    </>
  );
}

function Swap({ upgrade, commanderName }: { upgrade: PlayedUpgrade; commanderName: string | null }) {
  const { card, target, evidence, targetEvidence } = upgrade;
  return (
    <li className="flex items-start gap-3">
      <div className="flex shrink-0 items-center gap-1.5">
        <div className="w-16 sm:w-20">
          <FlippableCardImage card={target} zoomable sizes="80px" className="opacity-75 saturate-50" />
        </div>
        <ArrowRight aria-hidden className="size-4 text-muted-foreground" />
        <div className="w-16 sm:w-20">
          <FlippableCardImage card={card} zoomable sizes="80px" />
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-1 text-sm">
        <p className="font-bold">
          {displayName(card)} could replace {displayName(target)}
        </p>
        <p>
          {displayName(card)}: {popularityText(evidence, commanderName)}
        </p>
        <p className="text-muted-foreground">
          {displayName(target)}: {popularityText(targetEvidence, commanderName)}
        </p>
      </div>
    </li>
  );
}
