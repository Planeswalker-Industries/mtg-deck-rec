"use client";

import type { MouseEvent, ReactNode } from "react";
import type { CardSummary, Finish } from "@mtg/core/contract";
import { Check, X } from "lucide-react";
import { cn } from "cn";
import type { Route } from "next";
import Link from "next/link";
import { displayName } from "@/lib/cards";
import { CardBack } from "@/components/deck/card-back";
import { FoilCard } from "./foil-card";
import { DealtCard } from "./dealt-card";
import { ZoomableCard, type ZoomPrintings } from "./card-zoom";
import { OwnedCorner } from "./owned-corner";
import { InFrames } from "./plate-in-frames";
import { CARD_SHAPE, FOCUS_RING, GRID_COLUMNS, PHONE_HIT_AREA } from "@/lib/constants";

export interface PocketItem {
  card: CardSummary;
  /** Tells pockets apart where the card's id can't (a token's printings). Unset, the `href` or the card's id does. */
  id?: string;
  /** Shown under the card name; keep it to one or two short lines. */
  caption?: ReactNode;
  selected?: boolean;
  /**
   * Marks the card for a job: "cut" crosses it out, "add" ticks it. The mark glows around the card and its icon sits in
   * the upper part of the image, clear of the artist line.
   */
  mark?: "cut" | "add";
  /**
   * The card's page. In a `zoomable` grid a press on the image enlarges the card (its magnifier stays, as a sign), and
   * both the name under it and the enlarged card link here; otherwise the pocket itself is the link.
   */
  href?: string;
  /** Marks the card as owned (`OwnedCorner`); set only where owned and unowned cards mix. */
  owned?: boolean;
  /** Found on Assemble: the image dims and a green check sits over its upper part; the name says "Found". */
  found?: boolean;
  /** Under the caption, outside the pressable pocket, so it may hold its own link (a price to buy at). */
  footer?: ReactNode;
  /** The pocket's `data-tour` id, for the tours: on the part a tap selects or follows. */
  tourTarget?: string;
  /** The owned copy's finish: a foil or etched one shines in the pocket and tilts once enlarged. */
  finish?: Finish | undefined;
  /** Printings the enlarged card flips through (the collection's owned printings); needs `zoomable`. */
  printings?: () => ZoomPrintings | undefined;
}

const GRID_SIZES = "(min-width: 1024px) 160px, (min-width: 640px) 25vw, 33vw";

/**
 * Pockets are up to 160 CSS px wide, 320 device px on a 2x desktop screen: `small` (146 px) is blurry there, so the grid
 * takes `normal` (488 px, owner 2026-11-22). A pocket's face loads only once it comes near the window
 * (`DealtCard`'s `deferUntilNear`), so a long page fetches only what is about to scroll into view. Enlarging one
 * (`zoomable`) fetches `large`.
 */
const GRID_VARIANT = "normal";

/** The mark's glow, in the job's colour. */
const MARK_GLOW = {
  cut: "shadow-[0_0_0_2px_var(--cut),0_0_18px_color-mix(in_oklch,var(--cut),transparent_35%)]",
  add: "shadow-[0_0_0_2px_var(--add),0_0_18px_color-mix(in_oklch,var(--add),transparent_35%)]",
} as const;

function MarkedImage({
  card,
  mark,
  owned,
  found,
  belowZoom,
  deferFace,
}: {
  card: CardSummary;
  mark: "cut" | "add" | undefined;
  owned: boolean;
  found: boolean;
  belowZoom: boolean;
  deferFace: boolean;
}) {
  if (!mark && !owned && !found)
    return <DealtCard card={card} variant={GRID_VARIANT} alt="" sizes={GRID_SIZES} deferUntilNear={deferFace} />;
  const Icon = mark === "cut" ? X : Check;
  return (
    <span className="relative block">
      <DealtCard
        card={card}
        variant={GRID_VARIANT}
        alt=""
        sizes={GRID_SIZES}
        deferUntilNear={deferFace}
        className={cn(mark && MARK_GLOW[mark], mark === "cut" && "saturate-50", found && FOUND_IMAGE)}
      />
      {owned && <OwnedCorner belowZoom={belowZoom} />}
      {/* Upper 60% only: Scryfall's artist and copyright line along the bottom must stay visible. */}
      {mark && (
        <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 flex h-3/5 items-center justify-center">
          <Icon
            className={cn(
              "size-3/5 drop-shadow-[0_2px_4px_color-mix(in_oklch,var(--wood-bar),transparent_20%)]",
              mark === "cut" ? "text-cut" : "text-add",
            )}
            strokeWidth={3}
          />
        </span>
      )}
      {found && !mark && (
        <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 flex h-3/5 items-center justify-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-add text-(--paper) shadow-lift">
            <Check className="size-7" strokeWidth={3} />
          </span>
        </span>
      )}
    </span>
  );
}

/** A click a page may take over: the main button alone, no key held (those open a tab or a window, as on any link). */
const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** A found card's image (Assemble): faded and grey, its artist line still readable. */
const FOUND_IMAGE = "opacity-50 grayscale";

/**
 * A pocket grid still loading: card backs in the pockets the cards will fill. Each card then arrives face down too
 * (`DealtCard`) and turns over once its image has loaded.
 */
export function PocketGridLoading({ count, label }: { count: number; label: string }) {
  return (
    <div className="@container" role="status" aria-label={label}>
      <ul aria-hidden className={GRID_COLUMNS}>
        {Array.from({ length: count }, (_, i) => (
          <li key={i} className="p-1">
            <CardBack sizes={GRID_SIZES} eager />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Card images laid out like a binder page: 3 across on phones, up to 6 on wide screens.
 *
 * The columns answer to the **container**, not the viewport: the deck workspace puts this grid in a middle column
 * roughly half the page wide, where viewport breakpoints would have asked for six cards in the room for four.
 *
 * A client component even on server pages: the page then sends only the items, and each pocket's markup is drawn in
 * the browser, not repeated in the page's payload beside its HTML (a commander page holds about ninety pockets).
 */
export function PocketGrid({
  items,
  label,
  onSelect,
  onFollow,
  zoomable = false,
  deferFaces = false,
  immediateCount,
  columns = GRID_COLUMNS,
}: {
  items: PocketItem[];
  label: string;
  onSelect?: (card: CardSummary) => void;
  /**
   * Takes over a plain click on a linked pocket, which then stays a real link for crawlers and for a new tab: the build
   * start's Popular commanders pick their commander in place rather than load the address. Not prefetched, as it is
   * rarely followed. Not with `onSelect` or `zoomable`.
   */
  onFollow?: (item: PocketItem) => void;
  /**
   * Lets each card be enlarged. A pocket that selects keeps that press and gets a magnifier button; any other is
   * enlarged by pressing the card itself, and one with an `href` opens its page from the enlarged card. Hover works on
   * all of them.
   */
  zoomable?: boolean;
  /**
   * Requests each face only as it comes near the window (`DealtCard`'s `deferUntilNear`): for the long public card and
   * commander pages, whose main art must not wait behind screens of cards. Off elsewhere: inside a scrolling panel the
   * window's margin doesn't reach, and the browser's own lazy loading fetches ahead better there.
   */
  deferFaces?: boolean;
  /**
   * For a long grid (a whole collection): the pockets past this many mount a few a frame (`InFrames`), blank until
   * their turn, instead of all in one task. Unset, every pocket mounts at once.
   */
  immediateCount?: number;
  /** The columns' recipe: `CHOICE_COLUMNS` for a few cards to choose from, larger than a deck's. */
  columns?: string;
}) {
  return (
    <div className="@container">
      <ul aria-label={label} className={columns}>
        {items.map((item, index) => {
          const image = (
            <FoilCard finish={item.finish}>
              <MarkedImage
                card={item.card}
                mark={item.mark}
                owned={item.owned ?? false}
                found={item.found ?? false}
                // Pressable zoomable pockets put the magnifier in the image's top-left corner.
                belowZoom={zoomable && (onSelect !== undefined || item.href !== undefined)}
                deferFace={deferFaces}
              />
            </FoilCard>
          );
          const name = (
            <>
              {item.found && <span className="sr-only">Found: </span>}
              {displayName(item.card)}
            </>
          );
          const nameText = cn("line-clamp-2 text-sm leading-tight font-semibold", item.found && "text-muted-foreground");
          const caption = item.caption && <span className="mt-0.5 block text-xs leading-snug">{item.caption}</span>;
          const content = (
            <>
              {image}
              <span className={cn("mt-1.5", nameText)}>{name}</span>
              {caption}
            </>
          );
          // A zoomable pocket with a page: the image enlarges, and the name under it is the page's link, so the page
          // is a plain <a href> that crawlers can follow (the enlarged card's link exists only after a press).
          const linkedZoom = zoomable && !onSelect && item.href !== undefined;
          const pocket = onSelect ? (
            <button
              type="button"
              data-tour={item.tourTarget}
              onClick={() => onSelect(item.card)}
              aria-pressed={(item.selected ?? false) || item.mark !== undefined || (item.found ?? false)}
              className={cn(
                "block w-full rounded-lg p-1 text-left transition-colors hover:bg-sleeve/70",
                FOCUS_RING,
                item.selected && "bg-sleeve ring-2 ring-primary",
              )}
            >
              {content}
            </button>
          ) : item.href && !zoomable ? (
            <Link
              href={item.href as Route}
              data-tour={item.tourTarget}
              {...(onFollow && {
                prefetch: false,
                onClick: (event: MouseEvent<HTMLAnchorElement>) => {
                  if (!plainClick(event)) return;
                  event.preventDefault();
                  onFollow(item);
                },
              })}
              className={`${FOCUS_RING} block rounded-lg p-1 transition-[background-color,transform] duration-180 ease-table hover:-translate-y-0.5 hover:bg-sleeve/70`}
            >
              {content}
            </Link>
          ) : (
            <div className={cn("p-1", item.href && "rounded-lg transition-colors hover:bg-sleeve/70")}>{content}</div>
          );
          const key = item.id ?? item.href ?? item.card.id;
          const pocketItem = (
            <li key={key} className="min-w-0">
              {linkedZoom ? (
                <div className="rounded-lg p-1 transition-colors hover:bg-sleeve/70">
                  <ZoomableCard
                    card={item.card}
                    finish={item.finish}
                    printings={item.printings}
                    href={item.href}
                    magnifier
                    tourTarget={item.tourTarget}
                    className="rounded-lg"
                  >
                    {image}
                  </ZoomableCard>
                  {/*
                    No prefetch: a collection grid holds thousands of these, and each prefetch runs the proxy's page
                    check. The clamp sits on the inner span: on the link its overflow would clip the phone hit area.
                  */}
                  <Link
                    href={item.href as Route}
                    prefetch={false}
                    className={cn("group/name mt-1.5 block w-fit rounded-sm", PHONE_HIT_AREA, FOCUS_RING)}
                  >
                    <span className={cn(nameText, "underline-offset-2 group-hover/name:underline")}>{name}</span>
                  </Link>
                  {caption}
                </div>
              ) : zoomable ? (
                <ZoomableCard
                  card={item.card}
                  trigger={onSelect ? "icon" : "tap"}
                  finish={item.finish}
                  printings={item.printings}
                  href={onSelect ? undefined : item.href}
                  magnifier={!onSelect && item.href !== undefined}
                  tourTarget={onSelect ? undefined : item.tourTarget}
                  className="rounded-lg"
                >
                  {pocket}
                </ZoomableCard>
              ) : (
                pocket
              )}
              {item.footer && <div className="px-1 text-xs leading-snug">{item.footer}</div>}
            </li>
          );
          if (immediateCount === undefined) return pocketItem;
          // Until its turn, the pocket is its card's room on the paper with the name under it, at about its height: no
          // image, so a thousand of them cost little.
          const waiting = (
            <li aria-hidden data-pocket-placeholder className="min-w-0">
              <div className="p-1">
                <div className={cn(CARD_SHAPE, "w-full")} />
                <span className={cn("mt-1.5", nameText)}>{name}</span>
                {caption}
              </div>
              {item.footer && <div className="px-1 text-xs leading-snug">{item.footer}</div>}
            </li>
          );
          return (
            <InFrames key={key} immediate={index < immediateCount} waiting={waiting}>
              {pocketItem}
            </InFrames>
          );
        })}
      </ul>
    </div>
  );
}
