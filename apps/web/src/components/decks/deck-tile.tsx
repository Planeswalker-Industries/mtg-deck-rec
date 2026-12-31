"use client";

import { useRef } from "react";
import Image from "next/image";
import Link from "next/link";
import type { Route } from "next";
import {
  BookOpen,
  CircleAlert,
  Copy,
  Ellipsis,
  Hammer,
  Lock,
  SquarePen,
  Trash2,
  TriangleAlert,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import { COMMANDER_DECK_SIZE } from "@mtg/core/commander";
import type { SavedDeckSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { CardBack } from "@/components/deck/card-back";
import { COLOR_NAMES, ColorIdentity } from "@/components/deck/color-identity";
import { ExpandIcon } from "@/components/ui/expand-icon";
import { displayName } from "@/lib/cards";
import { SECTION_TITLE, FOCUS_RING, CARD_CORNERS, savedRoundHref } from "@/lib/constants";

/** The deck stack photo (public/decks/deck-stack.webp, resized from the owner's deck_preview.png) at its pixel size. */
const STACK = { src: "/decks/deck-stack.webp", width: 720, height: 679 } as const;
/** Scryfall's `normal` image size: the leaning card is at most about 125 px wide, and `normal` covers that at 2x. */
const CARD_PX = { width: 488, height: 680 } as const;

/**
 * Where the photo's leaning card sits, as a CSS 3D transform in container-width units (cqw), so it scales with the
 * tile. Fitted to the card's four corners in the photo (within 2 px of 868); the card is centred on (x, y).
 */
const LEAN = {
  centerXCqw: 70.073,
  centerYCqw: 48.453,
  widthCqw: 55.898,
  perspectiveCqw: 328.643,
  rotateXDeg: -0.286,
  rotateYDeg: 30.372,
  rotateZDeg: -12.072,
  /** A hair larger than the fit, so no sliver of the photo's grey card shows along an edge. */
  overscan: 1.012,
} as const;
const LEAN_HEIGHT_CQW = (LEAN.widthCqw * CARD_PX.height) / CARD_PX.width;

const LEAN_STYLE: React.CSSProperties = {
  left: `${LEAN.centerXCqw - LEAN.widthCqw / 2}cqw`,
  top: `${LEAN.centerYCqw - LEAN_HEIGHT_CQW / 2}cqw`,
  width: `${LEAN.widthCqw}cqw`,
  height: `${LEAN_HEIGHT_CQW}cqw`,
  transform: `perspective(${LEAN.perspectiveCqw}cqw) rotateX(${LEAN.rotateXDeg}deg) rotateY(${LEAN.rotateYDeg}deg) rotateZ(${LEAN.rotateZDeg}deg) scale(${LEAN.overscan})`,
};
/**
 * A companion (T126) leans against the stack's front left, smaller and turned the other way, clear of the commander's
 * card so neither covers the other's lower part (the artist line). In container-width units like `LEAN`.
 */
const COMPANION_LEAN = { leftCqw: 3, topCqw: 50, widthCqw: 30, rotateZDeg: -8 } as const;
const COMPANION_STYLE: React.CSSProperties = {
  left: `${COMPANION_LEAN.leftCqw}cqw`,
  top: `${COMPANION_LEAN.topCqw}cqw`,
  width: `${COMPANION_LEAN.widthCqw}cqw`,
  height: `${(COMPANION_LEAN.widthCqw * CARD_PX.height) / CARD_PX.width}cqw`,
  transform: `rotate(${COMPANION_LEAN.rotateZDeg}deg)`,
};
const STACK_ASPECT = `${STACK.width} / ${STACK.height}`;
/** The stack's widest, in rem: the tile's `max-w-56`, so wide tiles keep the photo a modest size. */
const STACK_MAX_REM = 14;
/** The popover's top in the tile (its wrapper is the container): the stack's height, the stack being the tile's width up to its cap. */
const POPOVER_TOP = `calc(min(100cqw, ${STACK_MAX_REM}rem) * ${STACK.height} / ${STACK.width} + 0.25rem)`;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
/** Calendar months and years vary; these averages only pick the unit a rounded "N months ago" reads in. */
const MONTH_MS = 30 * DAY_MS;
const YEAR_MS = 365 * DAY_MS;
const AGO_STEPS: [limitMs: number, unitMs: number, unit: Intl.RelativeTimeFormatUnit][] = [
  [HOUR_MS, MINUTE_MS, "minute"],
  [DAY_MS, HOUR_MS, "hour"],
  [WEEK_MS, DAY_MS, "day"],
  [MONTH_MS, WEEK_MS, "week"],
  [YEAR_MS, MONTH_MS, "month"],
  [Infinity, YEAR_MS, "year"],
];
const RELATIVE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "Updated 3 days ago": what tells decks with the same commander (and often the same name) apart. */
function updatedAgo(iso: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(iso));
  if (ms < MINUTE_MS) return "Updated just now";
  // The last step's limit is Infinity, so the loop always returns.
  for (const [limit, unitMs, unit] of AGO_STEPS) {
    if (ms < limit) return `Updated ${RELATIVE.format(-Math.round(ms / unitMs), unit)}`;
  }
  return "Updated a long time ago";
}

const MENU_ITEM_FOCUS = FOCUS_RING;

/**
 * Depth for the stack photo, which is otherwise a flat cut-out on the paper: a soft contact shadow under it and a wider
 * one further out. The selected tile's is deeper, as if lifted. Shadow colour is the onyx of the wood bar.
 * Both layers in one class, comma-separated (Tailwind emits a drop-shadow() per layer): two drop-shadow classes are
 * one utility, so `cn` would keep only the last.
 */
const STACK_SHADOW = "drop-shadow-[0_3px_3px_rgb(19_17_17/0.35),0_14px_14px_rgb(19_17_17/0.3)]";
const STACK_SHADOW_LIFTED = "drop-shadow-[0_5px_5px_rgb(19_17_17/0.35),0_24px_22px_rgb(19_17_17/0.35)]";
/** A deck that isn't at 100 cards sits in shadow, so its alert icon is what the eye lands on. */
const OFF_COUNT_DIM = "brightness-40";
/** The commander leaning on the stack casts its own shadow back onto it, to the left and down. */
const LEAN_SHADOW = "shadow-[-6px_6px_12px_rgb(19_17_17/0.45)]";
/**
 * The round chips on the stack photo (the Private lock, the actions button) and the count alert share one shape: a
 * brass rim and no drop shadow, since only cards in hand cast one. The lock and the actions sit on onyx, like the
 * other controls over pictures; the alert keeps its paper ground, as a red or amber chip over art does.
 */
const TILE_CHIP = "flex items-center justify-center rounded-full border border-brass";

type MenuItem = { key: string; label: string; aria: string; icon: LucideIcon; destructive?: boolean } & (
  { href: Route } | { onClick: () => void }
);

/**
 * The deck stack photo with a card leaning on it: the deck's commander, or the card back; a companion leans at its front
 * left. Decorative; whatever wraps it names the deck.
 */
export function DeckStack({
  cardSrc,
  companionSrc,
  className,
}: {
  /** Left out for a deck with no commander: the card back leans there, never the photo's blank grey card. */
  cardSrc?: string | undefined;
  companionSrc?: string | undefined;
  className?: string;
}) {
  return (
    <span className={cn("@container relative block", STACK_SHADOW, className)} style={{ aspectRatio: STACK_ASPECT }}>
      <Image src={STACK.src} alt="" width={STACK.width} height={STACK.height} unoptimized className="absolute inset-0 size-full" />
      {cardSrc ? (
        <Image
          src={cardSrc}
          alt=""
          width={CARD_PX.width}
          height={CARD_PX.height}
          unoptimized
          style={LEAN_STYLE}
          className={cn(`absolute ${CARD_CORNERS} bg-seam object-cover`, LEAN_SHADOW)}
        />
      ) : (
        <CardBack style={LEAN_STYLE} className={cn("absolute", LEAN_SHADOW)} />
      )}
      {companionSrc && (
        <Image
          src={companionSrc}
          alt=""
          width={CARD_PX.width}
          height={CARD_PX.height}
          unoptimized
          style={COMPANION_STYLE}
          className={cn(`absolute ${CARD_CORNERS} bg-seam object-cover`, LEAN_SHADOW)}
        />
      )}
    </span>
  );
}

/**
 * One saved deck as a stack of cards with its commander leaning against it; below, its name, colours, when it was last
 * updated and, if it isn't at 100 cards, its count.
 *
 * Selecting a tile grows it and shows its actions; the list keeps one tile selected at a time. A mouse selects by
 * hovering and opens the deck on click. A touch selects on the first tap and opens on the second; a tap outside any
 * tile clears it. The keyboard selects on focus. On touch screens a ⋯ button selects too, for anyone who doesn't guess
 * the first tap; where a pointer can hover, hovering already shows the actions, so the button is hidden there.
 * From sm up the actions open as a small popover over the tile's own name and colours, just under its cards; on phones
 * as a sheet along the bottom of the screen. Either way they never cover the next row's cards.
 */
export function DeckTile({
  deck,
  active,
  now,
  onActivate,
  onDeactivate,
  onDuplicate,
  onDelete,
}: {
  deck: SavedDeckSummary;
  active: boolean;
  /** The list's clock, so every tile's "Updated …" agrees. */
  now: number;
  onActivate: () => void;
  onDeactivate: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const href = deckHref(deck);
  const commander = deck.commanderKey.commanders[0];
  const linkRef = useRef<HTMLAnchorElement>(null);
  // The pointer behind the next click: a touch's first tap selects instead of following the link.
  const pointerRef = useRef<string>("");
  const ids = { description: `deck-tile-${deck.id}`, sheet: `deck-sheet-${deck.id}`, popover: `deck-popover-${deck.id}` };

  const items: MenuItem[] = [
    {
      key: "upgrade",
      label: "Upgrade",
      aria: `Upgrade ${deck.name} in the deck tool`,
      icon: WandSparkles,
      href: savedRoundHref(deck.code),
    },
    { key: "open", label: "Open", aria: `Open ${deck.name}`, icon: BookOpen, href },
    { key: "edit", label: "Edit", aria: `Edit ${deck.name}`, icon: SquarePen, href: `${href}/edit` as Route },
    { key: "assemble", label: "Assemble", aria: `Assemble ${deck.name}`, icon: Hammer, href: `${href}/assemble` as Route },
    { key: "copy", label: "Copy", aria: `Copy ${deck.name}`, icon: Copy, onClick: onDuplicate },
    { key: "delete", label: "Delete", aria: `Delete ${deck.name}`, icon: Trash2, onClick: onDelete, destructive: true },
  ];

  return (
    <li
      data-deck-tile={deck.id}
      data-active={active || undefined}
      className="relative data-active:z-30"
      onPointerEnter={(e) => e.pointerType === "mouse" && onActivate()}
      onPointerLeave={(e) => e.pointerType === "mouse" && active && onDeactivate()}
      onFocus={(e) => {
        // Keyboard focus only: Chrome focuses a link on a tap's pointerdown, which would skip the select step.
        if ((e.target as HTMLElement).matches(":focus-visible")) onActivate();
      }}
      onBlur={(e) => {
        if (active && !e.currentTarget.contains(e.relatedTarget)) onDeactivate();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && active) {
          onDeactivate();
          linkRef.current?.focus();
        }
      }}
    >
      <div
        className={cn(
          "relative origin-bottom transition-transform duration-200 ease-table motion-reduce:transition-none",
          active && "scale-105",
        )}
      >
        <Link
          ref={linkRef}
          href={href}
          // The name alone, so the tile reads as its deck; the commander, colours and state follow as its description.
          aria-label={deck.name}
          aria-describedby={ids.description}
          className="group block rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
          onPointerDown={(e) => {
            pointerRef.current = e.pointerType;
          }}
          onClick={(e) => {
            const pointer = pointerRef.current;
            pointerRef.current = "";
            if (!active && pointer !== "" && pointer !== "mouse") {
              e.preventDefault();
              onActivate();
            }
          }}
        >
          <span className="relative mx-auto block w-full max-w-56">
            <DeckStack
              cardSrc={commander?.images?.front.normal}
              companionSrc={deck.companion?.images?.front.normal}
              className={cn(
                "transition-[filter] duration-200",
                active && STACK_SHADOW_LIFTED,
                deck.cardCount !== COMMANDER_DECK_SIZE && OFF_COUNT_DIM,
              )}
            />
            <CountAlert count={deck.cardCount} expanded={active} />
            {!deck.isPublic && (
              // The photo's top left corner is empty table, so the badge covers no card.
              <span title="Private" className={cn(TILE_CHIP, "absolute top-0 left-0 size-9 bg-(--wood-bar) text-(--wood-ink)")}>
                <Lock aria-hidden className="size-5" />
              </span>
            )}
          </span>
          <span id={ids.description} className="sr-only">
            {describe(deck)}
          </span>
          <span className="mt-2 flex flex-col items-center gap-1.5 text-center">
            <span className={`line-clamp-2 ${SECTION_TITLE} break-words text-primary group-hover:underline`}>{deck.name}</span>
            <ColorIdentity identity={identityOf(deck)} size="lg" />
            <span aria-hidden suppressHydrationWarning className="text-sm text-muted-foreground">
              {updatedAgo(deck.updatedAt, now)}
            </span>
          </span>
        </Link>

        {/* Over the stack's top right corner: the photo's frame, so the button sits on the same spot at every size. Touch
            screens only: a hover shows the actions before a mouse could reach it, so there its click would do nothing. */}
        <span className="pointer-events-none absolute inset-x-0 top-0 mx-auto block w-full max-w-56" style={{ aspectRatio: STACK_ASPECT }}>
          <button
            type="button"
            aria-label={`Actions for ${deck.name}`}
            aria-expanded={active}
            aria-controls={`${ids.sheet} ${ids.popover}`}
            onClick={(e) => {
              // A mouse already opened the actions by hovering, so its click only keeps them open.
              const mouse = (e.nativeEvent as PointerEvent).pointerType === "mouse";
              if (active && !mouse) onDeactivate();
              else onActivate();
            }}
            // A 44 px touch target around a chip the size of the lock and the alert.
            className={cn(
              "group/actions pointer-events-auto absolute -top-2 -right-2 flex size-11 items-center justify-center rounded-full [@media(hover:hover)]:hidden",
              MENU_ITEM_FOCUS,
            )}
          >
            <span
              className={cn(
                TILE_CHIP,
                "size-9 bg-(--wood-bar) text-(--wood-link) transition-colors group-hover/actions:bg-(--wood-recessed) group-hover/actions:text-(--wood-accent-ink)",
                // Selected: the thick edge, in the colour that is pressable on onyx.
                active && "border-2 border-(--wood-link)",
              )}
            >
              <Ellipsis aria-hidden className="size-5" />
            </span>
          </button>
        </span>
      </div>

      {active && (
        <>
          {/* Phones: a sheet along the bottom of the screen, so the actions never cover the next row's cards. */}
          <div
            id={ids.sheet}
            role="group"
            aria-label={`Actions for ${deck.name}`}
            className="fixed inset-x-0 bottom-0 z-50 bg-popover px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-popover-foreground shadow-lift ring-1 ring-foreground/10 duration-200 animate-in fade-in-0 slide-in-from-bottom-8 motion-reduce:animate-none sm:hidden"
          >
            <p className={`${SECTION_TITLE} truncate border-b border-seam pb-2`}>{deck.name}</p>
            <div className="flex flex-col pt-1">
              {items.map((item) => (
                <MenuEntry key={item.key} item={item} className="min-h-12 gap-3 px-2 text-base" />
              ))}
            </div>
          </div>

          {/* From sm up: a popover the tile's width over its name and colours, its actions in a 3 by 2 grid, starting
              where the cards end. */}
          {/* The tile's width as a container, on this wrapper alone: on the tile, containment would trap the phone sheet. */}
          <div className="@container absolute inset-x-0 top-0 max-sm:hidden">
            <div
              id={ids.popover}
              role="group"
              aria-label={`Actions for ${deck.name}`}
              style={{ top: POPOVER_TOP }}
              // A little wider than the tile: the selected tile grows, and its name with it.
              className="absolute -inset-x-2 grid grid-cols-3 gap-1 rounded-lg bg-popover p-1 text-popover-foreground shadow-lift ring-1 ring-foreground/10 duration-100 animate-in fade-in-0 zoom-in-95 motion-reduce:animate-none"
            >
              {items.map((item) => (
                <MenuEntry key={item.key} item={item} className="min-h-14 flex-col justify-center gap-1 px-1 text-xs" />
              ))}
            </div>
          </div>
        </>
      )}
    </li>
  );
}

function MenuEntry({ item, className }: { item: MenuItem; className: string }) {
  const Icon = item.icon;
  const classes = cn(
    "flex items-center rounded-md font-semibold transition-colors",
    MENU_ITEM_FOCUS,
    item.destructive ? "text-destructive hover:bg-destructive/10" : "text-primary hover:bg-primary/10",
    className,
  );
  const content = (
    <>
      <Icon aria-hidden className="size-5" />
      {item.label}
    </>
  );
  return "href" in item ? (
    <Link href={item.href} aria-label={item.aria} className={classes}>
      {content}
    </Link>
  ) : (
    <button type="button" onClick={item.onClick} aria-label={item.aria} className={classes}>
      {content}
    </button>
  );
}

/**
 * A deck short of 100 cards (amber) or over it (red, as every over-target count): its icon over the dimmed stack,
 * opening to the count against 100 on hover or while the tile is selected. At 100 there's nothing to say.
 */
function CountAlert({ count, expanded }: { count: number; expanded: boolean }) {
  if (count === COMMANDER_DECK_SIZE) return null;
  const over = count > COMMANDER_DECK_SIZE;
  return (
    <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <ExpandIcon
        icon={over ? CircleAlert : TriangleAlert}
        tone={over ? "destructive" : "warning"}
        expanded={expanded}
        className="pointer-events-auto"
        label={
          <>
            <span className="font-mono">
              {count} / {COMMANDER_DECK_SIZE}
            </span>
            {/* A margin, so the word sits clear of the mono numbers. */}
            <span className="ml-1">cards</span>
          </>
        }
      />
    </span>
  );
}

/** What a screen reader hears after the deck's name: what the tile shows as pictures, chips and muted text. */
function describe(deck: SavedDeckSummary): string {
  const names = deck.commanderKey.commanders.map(displayName);
  const parts = [
    names.length === 0 ? "No commander" : `Led by ${names.join(" and ")}`,
    ...(deck.companion ? [`Companion ${displayName(deck.companion)}`] : []),
    [...(identityOf(deck) || "C")].map((c) => COLOR_NAMES[c] ?? c).join(", "),
  ];
  if (deck.cardCount !== COMMANDER_DECK_SIZE) parts.push(`${deck.cardCount} of ${COMMANDER_DECK_SIZE} cards`);
  if (!deck.isPublic) parts.push("Private");
  return `${parts.join(". ")}.`;
}

/** The commander segment is decoration; the code is what resolves the deck. */
export function deckHref(deck: Pick<SavedDeckSummary, "code" | "commanderKey">): Route {
  const commander = deck.commanderKey.commanders[0]?.slug ?? "deck";
  return `/decks/${commander}/${deck.code}` as Route;
}

export const WUBRG = "WUBRG";

export function identityOf(deck: SavedDeckSummary): string {
  const colors = new Set(deck.commanderKey.commanders.flatMap((c) => [...c.colorIdentity]));
  return [...WUBRG].filter((c) => colors.has(c)).join("");
}
