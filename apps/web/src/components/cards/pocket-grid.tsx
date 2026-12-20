import type { ReactNode } from "react";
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
import { FOCUS_RING } from "@/lib/constants";

export interface PocketItem {
  card: CardSummary;
  /** Shown under the card name; keep it to one or two short lines. */
  caption?: ReactNode;
  selected?: boolean;
  /**
   * Marks the card for a job: "cut" crosses it out, "add" ticks it. The mark glows around the card and its icon sits in
   * the upper part of the image, clear of the artist line.
   */
  mark?: "cut" | "add";
  /**
   * The card's page. In a `zoomable` grid a press enlarges the card and the enlarged card links here (its magnifier
   * stays, as a sign); otherwise the pocket itself is the link.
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
 * takes `normal` (488 px, owner 2026-11-22). Images load lazily, so a long deck page fetches only what scrolls into view.
 * Enlarging one (`zoomable`) fetches `large`.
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
}: {
  card: CardSummary;
  mark: "cut" | "add" | undefined;
  owned: boolean;
  found: boolean;
  belowZoom: boolean;
}) {
  if (!mark && !owned && !found) return <DealtCard card={card} variant={GRID_VARIANT} alt="" sizes={GRID_SIZES} />;
  const Icon = mark === "cut" ? X : Check;
  return (
    <span className="relative block">
      <DealtCard
        card={card}
        variant={GRID_VARIANT}
        alt=""
        sizes={GRID_SIZES}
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

/** A found card's image (Assemble): faded and grey, its artist line still readable. */
const FOUND_IMAGE = "opacity-50 grayscale";

/** The grid's columns, shared with its loading state so the backs sit where the cards will land. */
const GRID_COLUMNS = "grid grid-cols-3 gap-x-2 gap-y-4 @md:grid-cols-4 @xl:grid-cols-5 @3xl:grid-cols-6";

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
 */
export function PocketGrid({
  items,
  label,
  onSelect,
  zoomable = false,
}: {
  items: PocketItem[];
  label: string;
  onSelect?: (card: CardSummary) => void;
  /**
   * Lets each card be enlarged. A pocket that selects keeps that press and gets a magnifier button; any other is
   * enlarged by pressing the card itself, and one with an `href` opens its page from the enlarged card. Hover works on
   * all of them.
   */
  zoomable?: boolean;
}) {
  return (
    <div className="@container">
      <ul aria-label={label} className={GRID_COLUMNS}>
        {items.map((item) => {
          const content = (
            <>
              <FoilCard finish={item.finish}>
                <MarkedImage
                  card={item.card}
                  mark={item.mark}
                  owned={item.owned ?? false}
                  found={item.found ?? false}
                  // Pressable zoomable pockets put the magnifier in the image's top-left corner.
                  belowZoom={zoomable && (onSelect !== undefined || item.href !== undefined)}
                />
              </FoilCard>
              <span className={cn("mt-1.5 line-clamp-2 text-sm leading-tight font-semibold", item.found && "text-muted-foreground")}>
                {item.found && <span className="sr-only">Found: </span>}
                {displayName(item.card)}
              </span>
              {item.caption && <span className="mt-0.5 block text-xs leading-snug">{item.caption}</span>}
            </>
          );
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
              className={`${FOCUS_RING} block rounded-lg p-1 transition-[background-color,transform] duration-180 ease-table hover:-translate-y-0.5 hover:bg-sleeve/70`}
            >
              {content}
            </Link>
          ) : (
            <div className={cn("p-1", item.href && "rounded-lg transition-colors hover:bg-sleeve/70")}>{content}</div>
          );
          return (
            <li key={item.href ?? item.card.id} className="min-w-0">
              {zoomable ? (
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
        })}
      </ul>
    </div>
  );
}
