"use client";

import { useMemo, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { AffiliateStore, BuildResult, CardId, CardSummary } from "@mtg/core/contract";
import { buildCards, buildEntries, deckDiff, sortCards, type BuildRequest, type CardSort } from "@mtg/core/journey";
import { PriceTag } from "@/components/cards/buy-price";
import { CardPlate } from "@/components/cards/card-plate";
import { PlateScope } from "@/components/cards/plate-scope";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { type DeckView } from "@/components/decks/deck-view";
import { usePricedCards } from "@/lib/shown-prices";
import { cn } from "cn";
import { BOOK_PLATE_COLUMNS, SECTION_TITLE, FOCUS_RING } from "@/lib/constants";

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** What a fitted list lost and gained against the build; null when the build fitted no list. */
export function fitDiff(request: BuildRequest, result: BuildResult) {
  if (!request.list) return null;
  const commanders = request.commanders.map((c) => c.id);
  return deckDiff({ commanders, cards: request.list.entries }, { commanders, cards: buildEntries(result) });
}

export const copies = (changes: readonly { quantity: number }[]) => changes.reduce((n, c) => n + c.quantity, 0);

/** What fitting a list changed, as a sentence: how much of it stayed, and how much came from the collection instead. */
export function fitSummary(listCopies: number, removed: number, added: number): string {
  const kept = listCopies - removed;
  return `Kept ${kept} of the list's ${listCopies} cards. ${count(removed, "card")} you don't own ${removed === 1 ? "was" : "were"} swapped for ${count(added, "card")} from your collection.`;
}

/**
 * One group of the build's cards, as whole card images or as plates (the toggle above the groups), in the sort chosen
 * above them. In the image grid a card with several copies says how many; `alwaysCount` says it for one copy too
 * (basic lands).
 */
export function BuildCards({
  view,
  sort,
  label,
  entries: unsorted,
  mark,
  alwaysCount = false,
  store,
  onSelect,
}: {
  view: DeckView;
  sort: CardSort;
  label: string;
  /** `note`: a line under a card's image, e.g. that it isn't owned and what it costs. `owned`: its plate shows no price. */
  entries: readonly { card: CardSummary; quantity: number; note?: string; owned?: boolean }[];
  mark?: "cut" | "add";
  alwaysCount?: boolean;
  /** The store the deck's Buy opens on, whose prices the plates show. */
  store?: AffiliateStore;
  /** Opens a card's zoom with its score. */
  onSelect?: (cardId: CardId) => void;
}) {
  const listed = useMemo(() => unsorted.map((e) => e.card), [unsorted]);
  const { priceOf } = usePricedCards(listed);
  // A price sort goes by the price shown.
  const entries = sortCards(unsorted, sort, (e) => priceOf(e.card));
  if (view === "plates") {
    return (
      <PlateScope>
        <ul aria-label={label} className={BOOK_PLATE_COLUMNS}>
          {entries.map(({ card, quantity, note, owned }) => (
            <CardPlate
              key={card.id}
              card={card}
              quantity={quantity}
              mark={mark}
              onSelect={onSelect ? () => onSelect(card.id) : undefined}
              // The note goes at the end of the row, as the shopping list puts its prices; the mana cost makes room for it.
              // Every other card there is to buy shows its price (T102), a copy's price for a stack of basics.
              {...(note !== undefined
                ? {
                    showCost: false,
                    trailing: <span className="px-1 font-mono text-xs whitespace-nowrap text-muted-foreground">{note}</span>,
                  }
                : owned
                  ? {}
                  : {
                      trailing: (
                        <PriceTag
                          price={card.price}
                          cardId={card.id}
                          store={store}
                          lower
                          className="mx-1 text-xs whitespace-nowrap text-muted-foreground"
                        />
                      ),
                    })}
            />
          ))}
        </ul>
      </PlateScope>
    );
  }
  return (
    <PocketGrid
      // A pocket that opens the zoom with its score doesn't need the magnifier.
      zoomable={!onSelect}
      label={label}
      {...(onSelect ? { onSelect: (card: CardSummary) => onSelect(card.id) } : {})}
      items={entries.map(({ card, quantity, note }) => ({
        card,
        ...(mark ? { mark } : {}),
        ...(note !== undefined
          ? { caption: <span className="font-mono text-muted-foreground">{note}</span> }
          : alwaysCount || quantity > 1
            ? { caption: <span className="font-mono text-muted-foreground">{count(quantity, "copy", "copies")}</span> }
            : {}),
      }))}
    />
  );
}

/**
 * A section of the built deck that folds from its heading; every one starts open. A seam closes each one, open or
 * folded, so the groups read apart on the one sheet; the sheet's own edge closes the last.
 */
export function BuildSection({
  id,
  title,
  className,
  children,
}: {
  id: string;
  title: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="border-b border-seam pb-3 last:border-b-0 last:pb-0">
      <details open className="group/section">
        <summary
          className={`${FOCUS_RING} flex min-h-11 cursor-pointer list-none items-center gap-2 marker:content-none [&::-webkit-details-marker]:hidden`}
        >
          <h2 id={id} className={cn(SECTION_TITLE, className)}>
            {title}
          </h2>
          <ChevronDown aria-hidden className="size-5 shrink-0 text-primary rotate-180 transition-transform group-open/section:rotate-0" />
        </summary>
        <div className="mt-2">{children}</div>
      </details>
    </section>
  );
}

/** The list's cards and the build's, side by side as what went out and what came in. */
export function FitChanges({
  request,
  result,
  view,
  sort,
}: {
  request: BuildRequest;
  result: BuildResult;
  view: DeckView;
  sort: CardSort;
}) {
  const list = request.list;
  const diff = fitDiff(request, result);
  if (!list || !diff) return null;
  const built = buildCards(result);
  const named = (changes: { cardId: CardId; quantity: number }[], from: ReadonlyMap<CardId, CardSummary>) =>
    changes.flatMap(({ cardId, quantity }) => {
      const card = from.get(cardId);
      return card ? [{ card, quantity }] : [];
    });
  const grid = (entries: { card: CardSummary; quantity: number }[], label: string, mark: "cut" | "add") => (
    // What came in is from the collection; what went out isn't owned, so it keeps its price.
    <BuildCards
      view={view}
      sort={sort}
      label={label}
      entries={mark === "add" ? entries.map((e) => ({ ...e, owned: true })) : entries}
      mark={mark}
    />
  );
  const out = named(diff.removed, list.cards);
  const into = named(diff.added, built);
  return (
    <>
      {out.length > 0 && (
        <BuildSection id="fit-out" className="text-cut" title="Out: not in your collection">
          {grid(out, "Cards from the list you don't own", "cut")}
        </BuildSection>
      )}
      {into.length > 0 && (
        <BuildSection id="fit-in" className="text-add" title="In: from your collection">
          {grid(into, "Cards from your collection that took their place", "add")}
        </BuildSection>
      )}
    </>
  );
}
