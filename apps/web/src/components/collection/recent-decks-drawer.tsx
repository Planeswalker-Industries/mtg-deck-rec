"use client";

import { createContext, useContext, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import type { SavedDeckSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { CARD_BACK_SRC, DeckStack, deckHref } from "@/components/decks/deck-tile";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { FOCUS_RING } from "@/lib/constants";
import { pickRecentDecks, readRecentDeckCodes } from "@/lib/recent-decks";

/** One deck always; a second where the drawer is wide enough for two (owner, 2026-12-18). */
const RECENT_DECKS_SHOWN = 2;
/** A drag this far down the bar opens the drawer; shorter is a tap. As the Deck stats bar's swipe up. */
const SWIPE_OPEN_PX = 24;
/** A drag this far up the drawer's handle closes it. */
const SWIPE_CLOSE_PX = 48;
const DRAWER_ID = "recent-decks-drawer";
/** Its name for assistive tech only (owner, 2026-12-18): on screen the bar is a chevron and nothing else. */
const NAME = "Recent decks";
/** The bar's slide out from under the header once the page has loaded: long enough to be seen, short enough not to wait on. */
const REVEAL_S = 0.35;
/** How far the bar eases down under a mouse, inviting the pull: enough to see it move, a quarter of the bar or so. */
const PEEK_PX = 6;
/** The ease down under the mouse: quicker than the reveal, as an answer to the pointer. */
const PEEK_S = 0.2;

/**
 * Whether the page under the bar has finished loading. Until it has, the bar waits tucked behind the header, then
 * slides into view (owner, 2026-12-18). The collection page provides it; anywhere else the bar simply shows.
 */
export const RecentDecksReady = createContext(true);

/**
 * The player's last opened decks, in a drawer pulled down from a slim bar under the header: the Deck stats bar turned
 * upside down. Both run the header's full width on the sheets' paper, and the drawer slides out from beneath the
 * header (the bar's top, measured on opening) rather than over it. Closed on every visit; a tap or a swipe down opens
 * it, and its handle row closes it (tap, or swipe up).
 * `decks` are the player's own, read fresh on the server; this browser only says which were opened last, read when the
 * drawer opens so the server's markup and the first render agree.
 */
export function RecentDecksDrawer({ decks }: { decks: SavedDeckSummary[] }) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<SavedDeckSummary[]>([]);
  const [below, setBelow] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  const ready = useContext(RecentDecksReady);
  const reduce = useReducedMotion();
  const startY = useRef<number | null>(null);
  const swiped = useRef(false);

  const openDrawer = () => {
    setShown(pickRecentDecks(decks, readRecentDeckCodes(), RECENT_DECKS_SHOWN));
    // The header scrolls away with the page: once the bar has gone above the window, the drawer hangs from its top.
    setBelow(Math.max(0, barRef.current?.getBoundingClientRect().top ?? 0));
    setOpen(true);
  };

  return (
    <>
      {/*
        Flush under the header and as wide (out of the page column to the window's edges; the root clips the overflow).
        The strip is half a touch target tall; its button is a whole one, reaching down into the gap under it. The box
        keeps the strip's place and clips only above its top edge, the header's foot: the strip waits up there, hidden,
        while its button's reach below stays clear. Out of reach while it waits. Under a mouse it eases down a little,
        and back up when the mouse leaves: its paper runs PEEK_PX higher than the box, behind the header, so easing
        down never opens a gap under the header.
      */}
      <div ref={barRef} inert={!ready} className="relative z-10 -mt-4 mx-[calc(50%-50vw)] h-5.5 [clip-path:inset(0_0_-3rem_0)] sm:h-4">
        <motion.div
          className="paper-ground absolute inset-x-0 bottom-0 border-b-2 border-brass"
          style={{ top: -PEEK_PX }}
          initial={false}
          animate={{ y: ready ? 0 : "-100%" }}
          // Motion's hover is the mouse's alone: a tap never sets it off.
          whileHover={ready && !reduce ? { y: PEEK_PX, transition: { duration: PEEK_S, ease: "easeOut" } } : undefined}
          transition={reduce ? { duration: 0 } : { duration: REVEAL_S, ease: "easeOut" }}
        >
          <button
            type="button"
            aria-label={NAME}
            aria-expanded={open}
            // The drawer is only in the document while open, so the reference is too.
            aria-controls={open ? DRAWER_ID : undefined}
            style={{ top: PEEK_PX }}
            className="absolute inset-x-0 flex h-11 cursor-pointer touch-none items-start justify-center focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary sm:h-8"
            onPointerDown={(e) => {
              // Captured, so a mouse drag that leaves the bar still ends here.
              e.currentTarget.setPointerCapture(e.pointerId);
              startY.current = e.clientY;
              swiped.current = false;
            }}
            onPointerUp={(e) => {
              if (startY.current !== null && e.clientY - startY.current > SWIPE_OPEN_PX) {
                swiped.current = true;
                openDrawer();
              }
              startY.current = null;
            }}
            onClick={(e) => {
              // The click a mouse swipe ends with is skipped; a key's click (detail 0) never is, and clears the flag.
              const skip = swiped.current && e.detail > 0;
              swiped.current = false;
              if (!skip) openDrawer();
            }}
          >
            <span className="flex h-5.5 items-center sm:h-4">
              <ChevronDown aria-hidden className="size-4 text-primary" />
            </span>
          </button>
        </motion.div>
      </div>
      <Drawer closeOnBack open={open} onOpenChange={setOpen}>
        <DrawerContent
          id={DRAWER_ID}
          side="top"
          paper
          below={below}
          showCloseButton={false}
          aria-describedby={undefined}
          className="gap-0 p-0"
        >
          <DrawerTitle className="sr-only">{NAME}</DrawerTitle>
          {/* The container is the drawer's width, so the row knows whether a second deck fits beside the first. */}
          <div className="page-column @container py-4">
            <ul className="grid grid-cols-1 gap-3 @min-[22rem]:grid-cols-2">
              {shown.map((deck, i) => (
                // The second deck only where two fit side by side.
                <li key={deck.id} className={cn(i > 0 && "hidden @min-[22rem]:block")}>
                  <RecentDeck deck={deck} onOpen={() => setOpen(false)} />
                </li>
              ))}
            </ul>
          </div>
          <button
            type="button"
            aria-label={`Close ${NAME.toLowerCase()}`}
            className="flex min-h-11 w-full shrink-0 cursor-pointer touch-none items-center justify-center border-t border-seam focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              startY.current = e.clientY;
            }}
            onPointerUp={(e) => {
              if (startY.current !== null && startY.current - e.clientY > SWIPE_CLOSE_PX) setOpen(false);
              startY.current = null;
            }}
            onClick={() => setOpen(false)}
          >
            <ChevronUp aria-hidden className="size-5 text-primary" />
          </button>
        </DrawerContent>
      </Drawer>
    </>
  );
}

function RecentDeck({ deck, onOpen }: { deck: SavedDeckSummary; onOpen: () => void }) {
  const commander = deck.commanderKey.commanders[0];
  return (
    <Link href={deckHref(deck)} onClick={onOpen} className={cn("group flex items-center gap-3 rounded-md", FOCUS_RING)}>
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
