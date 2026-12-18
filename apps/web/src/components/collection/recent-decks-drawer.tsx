"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import type { SavedDeckSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { CARD_BACK_SRC, DeckStack, deckHref } from "@/components/decks/deck-tile";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { FOCUS_RING, SUBSECTION_TITLE } from "@/lib/constants";
import { pickRecentDecks, readRecentDeckCodes } from "@/lib/recent-decks";

/** One deck always; a second where the row is wide enough for two (owner, 2026-12-18). */
const RECENT_DECKS_SHOWN = 2;

/**
 * The player's last opened decks, folded under a chevron bar at the top of their collection: closed on every visit,
 * a tap away from the deck they were just working on. `decks` are the player's own, read fresh on the server; this
 * browser only says which were opened last.
 */
export function RecentDecksDrawer({ decks }: { decks: SavedDeckSummary[] }) {
  const [open, setOpen] = useState(false);
  // Read when opened, not on render: the bar starts closed, so the server's markup and the first render agree.
  const [shown, setShown] = useState<SavedDeckSummary[]>([]);
  const panelId = useId();

  function toggle() {
    if (!open) setShown(pickRecentDecks(decks, readRecentDeckCodes(), RECENT_DECKS_SHOWN));
    setOpen(!open);
  }

  return (
    <Sheet as="div" padding="bar" className="flex flex-col">
      <Button
        type="button"
        variant="ghost"
        size="lg"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
        className="-mx-2.5 justify-between self-stretch max-sm:-mx-3"
      >
        <span className={SUBSECTION_TITLE}>Recent decks</span>
        <ChevronDown
          aria-hidden
          className={cn("size-5 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")}
        />
      </Button>
      {open && (
        // The container is the panel's width, so the row knows whether a second deck fits beside the first.
        <div id={panelId} className="@container border-t border-seam pt-3 pb-2">
          <ul className="grid grid-cols-1 gap-3 @min-[22rem]:grid-cols-2">
            {shown.map((deck, i) => (
              // The second deck only where two fit side by side.
              <li key={deck.id} className={cn(i > 0 && "hidden @min-[22rem]:block")}>
                <RecentDeck deck={deck} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </Sheet>
  );
}

function RecentDeck({ deck }: { deck: SavedDeckSummary }) {
  const commander = deck.commanderKey.commanders[0];
  return (
    <Link href={deckHref(deck)} className={cn("group flex items-center gap-3 rounded-md", FOCUS_RING)}>
      {/* The leaning card is about 45 px wide here, so Scryfall's small image covers it at 2x. */}
      <DeckStack
        cardSrc={commander?.images?.front.small ?? CARD_BACK_SRC}
        companionSrc={deck.companion?.images?.front.small}
        className="w-20 shrink-0"
      />
      <span className="line-clamp-2 min-w-0 font-semibold break-words text-primary group-hover:underline">{deck.name}</span>
    </Link>
  );
}
