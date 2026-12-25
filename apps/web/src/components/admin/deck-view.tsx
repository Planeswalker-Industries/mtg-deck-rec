"use client";

import type { Route } from "next";
import NextLink from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { ExternalLink, Lock } from "lucide-react";
import { cn } from "cn";
import { groupDeck, type DeckEntry } from "@mtg/core/scoring";
import { buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { PocketGrid, PocketGridLoading } from "@/components/cards/pocket-grid";
import { CardImage } from "@/components/cards/card-image";
import { CardPlate } from "@/components/cards/card-plate";
import { DeckViewToggle, useDeckView } from "@/components/decks/deck-view";
import { FOCUS_RING, PLATE_COLUMNS, SUBSECTION_TITLE, TEXT_LINK } from "@/lib/constants";
import { Recorded } from "./account-sheet";
import { adminApi } from "./api";
import { Board } from "./console/board";
import { ConsolePage } from "./console/page";
import { Facts } from "./console/record-sheet";
import { DECKS_QUERY, DeckActions } from "./deck-actions";
import { when } from "./format";
import { ONE_LOOK } from "./one-look";

/** Pockets drawn face down while the cards load: two rows on a desktop. */
const LOADING_CARDS = 12;

/**
 * One saved deck in full, public or private: what it is, whose it is, and every card by type. Its own page on the site
 * answers only its owner when it is private; this reads the same deck through the admin functions, which record it.
 */
export function DeckView() {
  const { id = "" } = useParams();
  const [view, setView] = useDeckView();
  const found = useQuery({
    queryKey: [...DECKS_QUERY, "one", id],
    queryFn: () => adminApi.getDecks({ search: id, visibility: "all", sort: "updated_at", ascending: false, offset: 0 }),
    ...ONE_LOOK,
  });
  const cards = useQuery({ queryKey: ["admin", "deck-cards", id], queryFn: () => adminApi.getDeckCards(id), ...ONE_LOOK });
  const deck = found.data?.decks.find((d) => d.id === id);
  if (found.isError || (found.data && !deck)) {
    return (
      <ConsolePage title="Deck">
        <Board>
          <ErrorText>{found.error?.message ?? "No deck has that id. Its owner may have deleted it."}</ErrorText>
        </Board>
      </ConsolePage>
    );
  }

  const shown = (cards.data ?? []).filter((c) => c.card !== null);
  const missing = (cards.data ?? []).filter((c) => c.card === null);
  const entries = (section: "commander" | "main") =>
    shown.filter((c) => c.section === section).map((c) => ({ card: c.card!, quantity: c.quantity }));
  const commanders = entries("commander");
  const groups = groupDeck(entries("main"), "type");
  const pockets = (group: DeckEntry[]) =>
    group.map((entry) => ({
      card: entry.card,
      href: `/card/${entry.card.slug}`,
      ...(entry.quantity > 1 ? { caption: `${entry.quantity} copies` } : {}),
    }));

  return (
    <ConsolePage
      title={deck?.name ?? "Deck"}
      tools={
        deck && (
          <>
            {deck.path && (
              <a href={deck.path} target="_blank" rel="noopener" className={buttonVariants({ variant: "outline", size: "lg" })}>
                <ExternalLink aria-hidden />
                Its page
              </a>
            )}
            <DeckActions deck={deck} />
          </>
        )
      }
    >
      <Sheet as="div" padding="page" inset className="paper flex min-w-0 flex-col gap-6">
        <div className={cn("grid min-w-0 gap-6", commanders.length > 0 && "sm:grid-cols-[auto_minmax(0,1fr)]")}>
          {commanders.length > 0 && (
            // The commander leads the deck, so it stands beside the facts rather than alone on a row of its own.
            <div className="flex gap-3 max-sm:justify-center">
              {commanders.map(({ card }) => (
                <NextLink key={card.id} href={`/card/${card.slug}` as Route} className={cn(FOCUS_RING, "w-40")}>
                  <CardImage card={card} variant="normal" sizes="160px" />
                </NextLink>
              ))}
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-4">
            {deck ? (
              <Facts
                facts={[
                  [
                    "Owner",
                    <Link key="o" to={`/users/${deck.userId}/show/decks`} className={TEXT_LINK}>
                      {deck.ownerEmail ?? deck.ownerName ?? deck.userId}
                    </Link>,
                  ],
                  [
                    "Visibility",
                    deck.isPublic ? (
                      "Public"
                    ) : (
                      <span key="v" className="flex items-center gap-1.5">
                        <Lock aria-hidden className="size-4" />
                        Private
                      </span>
                    ),
                  ],
                  ["Cards", String(deck.cardCount)],
                  ["Bracket", deck.bracket ? String(deck.bracket) : "None set"],
                  ["Built", deck.isBuilt ? "Yes" : "No"],
                  ["Updated", when(deck.updatedAt)],
                  ["Saved", when(deck.createdAt)],
                ]}
              />
            ) : (
              <Skeleton className="h-16 w-full" />
            )}
            <DeckViewToggle view={view} onChange={setView} className="mt-auto" />
          </div>
        </div>
        {cards.isError && <ErrorText>{cards.error.message}</ErrorText>}
        {cards.isPending && <PocketGridLoading count={LOADING_CARDS} label="Loading the cards" />}
        {groups.map((group) => (
          <section key={group.key} aria-labelledby={`deck-${group.key}`} className="flex min-w-0 flex-col gap-3">
            <h2 id={`deck-${group.key}`} className={SUBSECTION_TITLE}>
              {group.label} <span className="font-mono text-base font-normal text-muted-foreground">{group.count}</span>
            </h2>
            {view === "plates" ? (
              <ul className={PLATE_COLUMNS}>
                {group.entries.map((entry) => (
                  <CardPlate key={entry.card.id} card={entry.card} quantity={entry.quantity} href={`/card/${entry.card.slug}`} />
                ))}
              </ul>
            ) : (
              <PocketGrid label={group.label} zoomable deferFaces items={pockets(group.entries)} />
            )}
          </section>
        ))}
        {missing.length > 0 && (
          <p className="text-sm">No longer in the catalog: {missing.map((c) => `${c.quantity} ${c.name}`).join(", ")}.</p>
        )}
        <Recorded what="this deck" />
      </Sheet>
    </ConsolePage>
  );
}
