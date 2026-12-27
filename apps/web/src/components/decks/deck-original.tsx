"use client";

import { useId, useMemo, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import type { DeckId, DeckInput } from "@mtg/core/contract";
import { sortCards, type CardSort } from "@mtg/core/journey";
import { cn } from "cn";
import { CardPlate } from "@/components/cards/card-plate";
import { PocketGrid } from "@/components/cards/pocket-grid";
import type { DeckView } from "@/components/decks/deck-view";
import { Button } from "@/components/ui/button";
import { getApis } from "@/lib/api/client";
import { formatAsOf } from "@/lib/format";
import { TEXT_LINK, SUBSECTION_TITLE, SECTION_TITLE, FOCUS_RING } from "@/lib/constants";
import type { DeckBuildInfo, DeckOriginal as DeckOriginalData } from "@/lib/server/deck-page";
import { ErrorText } from "@/components/ui/error-text";
import { Sheet } from "@/components/ui/sheet";
import { usePricedCards } from "@/lib/shown-prices";

/**
 * How the deck differs from the one its owner first brought, and for the owner a way to put that one back.
 *
 * Restoring writes the original's cards over the deck through the same save every edit uses; the original itself
 * stays, so a restored deck can be run through the tool again and the comparison starts from the same place.
 * The heading folds the cards away. The out-and-in count is read out only; a deck that matches its original says so.
 * A copy of another player's deck links that deck under the heading while the viewer can still see it, and says it
 * was cloned from a deleted deck once that deck is gone.
 */
export function DeckOriginal({
  deckId,
  name,
  isOwner,
  original,
  view,
  sort,
  copiedFrom,
  clonedFromDeleted,
}: {
  deckId: DeckId;
  name: string;
  isOwner: boolean;
  original: DeckOriginalData;
  view: DeckView;
  /** The page's sort, applied to Out and In alike. */
  sort: CardSort;
  copiedFrom: DeckBuildInfo["copiedFrom"];
  clonedFromDeleted: boolean;
}) {
  const router = useRouter();
  const bodyId = useId();
  const [open, setOpen] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unchanged = original.out.length === 0 && original.in.length === 0;
  const listed = useMemo(() => [...original.out, ...original.in].map((entry) => entry.card), [original]);
  const { priceOf } = usePricedCards(listed);
  // A price sort goes by the price shown.
  const out = useMemo(() => sortCards(original.out, sort, (entry) => priceOf(entry.card)), [original.out, sort, priceOf]);
  const put = useMemo(() => sortCards(original.in, sort, (entry) => priceOf(entry.card)), [original.in, sort, priceOf]);
  const copies = (list: DeckOriginalData["out"]) => list.reduce((n, c) => n + c.quantity, 0);

  async function restore(deck: DeckInput) {
    setBusy(true);
    setError(null);
    const result = await getApis().actions.saveDeck({ deckId, name, deck, isPublic: true });
    setBusy(false);
    setConfirming(false);
    if (result.ok) router.refresh();
    else setError(result.error.message);
  }

  const grid = (list: DeckOriginalData["out"], label: string, mark: "cut" | "add") =>
    view === "plates" ? (
      <ul aria-label={label} className="flex flex-col gap-1.5">
        {list.map(({ card, quantity }) => (
          <CardPlate key={card.id} card={card} quantity={quantity} mark={mark} href={`/card/${card.slug}`} />
        ))}
      </ul>
    ) : (
      <PocketGrid
        zoomable
        label={label}
        items={list.map(({ card, quantity }) => ({
          card,
          mark,
          href: `/card/${card.slug}`,
          ...(quantity > 1 ? { caption: <span className="font-mono">×{quantity}</span> } : {}),
        }))}
      />
    );

  return (
    <Sheet aria-labelledby="deck-original" className="flex flex-col gap-4">
      <div>
        <h2 id="deck-original">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => setOpen((o) => !o)}
            className={`flex min-h-11 items-center gap-2 rounded-lg ${SECTION_TITLE} ${FOCUS_RING}`}
          >
            {/* After its name in the book, as on the groups above it. */}
            <ChevronDown aria-hidden className={cn("size-5 text-primary transition-transform lg:order-last", !open && "-rotate-90")} />
            Changelog
          </button>
        </h2>
        {copiedFrom && (
          <p className="mt-1 text-sm">
            Copied from{" "}
            <Link href={`/decks/${copiedFrom.slug}/${copiedFrom.code}` as Route} className={TEXT_LINK}>
              {copiedFrom.name}
            </Link>
          </p>
        )}
        {/* Owner's wording (2026-12-01). */}
        {clonedFromDeleted && <p className="mt-1 text-sm">Originally cloned from a deleted deck</p>}
        <p className={unchanged ? "mt-1 text-sm text-muted-foreground" : "sr-only"}>
          {unchanged
            ? `This deck matches the list it started from on ${formatAsOf(original.savedAt)}.`
            : `${copies(original.out)} out and ${copies(original.in)} in since the list it started from on ${formatAsOf(original.savedAt)}.`}
        </p>
      </div>

      {open && (
        <div id={bodyId} className="flex flex-col gap-4">
          {/* Plates sit Out beside In, as on Finish. Images need the width, so they do on the book's page only, where half
              of it holds three across at the decklist's own card size. */}
          <div
            className={
              view === "plates" ? "grid grid-cols-2 items-start gap-x-3" : "flex flex-col gap-4 lg:grid lg:grid-cols-2 lg:items-start"
            }
          >
            {original.out.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className={`${SUBSECTION_TITLE} text-cut`}>Out</h3>
                {grid(out, "Cards taken out since the original", "cut")}
              </div>
            )}
            {original.in.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className={`${SUBSECTION_TITLE} text-add`}>In</h3>
                {grid(put, "Cards put in since the original", "add")}
              </div>
            )}
          </div>

          {isOwner && !unchanged && (
            <div className="flex flex-wrap items-center gap-2">
              {confirming ? (
                <>
                  <span className="text-sm">Replace this deck&apos;s cards with the original list?</span>
                  <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void restore(original.deck)}>
                    {busy ? "Restoring…" : "Restore original"}
                  </Button>
                  <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
                    Keep this version
                  </Button>
                </>
              ) : (
                <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)}>
                  Restore original
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </Sheet>
  );
}
