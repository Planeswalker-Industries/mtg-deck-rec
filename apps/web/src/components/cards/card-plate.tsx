"use client";

import { memo, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { Check, Crown, Minus, Plus, Repeat2, Trash2 } from "lucide-react";
import type { CardSummary, Finish } from "@mtg/core/contract";
import { cn } from "cn";
import { useShownCard } from "./card-printings";
import { FoilCard, FoilGlint, glintTimeline, reflects } from "./foil-card";
import { DealtCard } from "./dealt-card";
import { usePlateInk } from "./use-plate-ink";
import { ZoomableCard, type ZoomPrintings } from "@/components/cards/card-zoom";
import { ManaCost } from "@/components/cards/mana-cost";
import { displayName } from "@/lib/cards";
import { CARD_CORNERS } from "@/lib/constants";

/** The floating card shown beside a hovered row: the `normal` image's own width at half size, so it stays sharp. */
const PREVIEW_WIDTH_PX = 244;
/** Scryfall cards are 488×680; the preview keeps that shape. */
const PREVIEW_HEIGHT_PX = Math.round((PREVIEW_WIDTH_PX * 680) / 488);
/** Space between the row and the floating card, and between the card and the window edge. */
const PREVIEW_GAP_PX = 12;
/**
 * The plate's pressable area, either way (enlarge, or select): onyx under the art, so the name reads in light ink over
 * the painting and where it fades out alike. The actions cell beside it stays paper.
 */
const PLATE_AREA = "relative flex h-full min-w-0 items-center gap-2 bg-(--wood-bar) pr-2 pl-3";
/** A found card's art (Assemble): faded and grey, so what is still to find stands out. */
const FOUND_ART = "opacity-30 grayscale";
/**
 * A found card's name: light ink at 70% over onyx still reads well above AA (about 8:1). The ink fades, not the row:
 * the Game Changer chip keeps its own colours and its contrast.
 */
const FOUND_INK = "text-(--wood-ink)/70";

/** A pointer passing over the list shouldn't flicker a card up for every row it crosses. */
const PREVIEW_DELAY_MS = 120;
/** A finger dragging a row left this far removes it (`onSwipeAway`): about a third of a phone-width row. */
const SWIPE_AWAY_PX = 96;

/**
 * Where the preview goes: to the left of the row (the decklist is the right half, so the card lands over the search
 * side), or to its right when there is no room, and never past the top or bottom of the window.
 */
function previewPosition(row: DOMRect): { top: number; left: number } {
  const left =
    row.left - PREVIEW_WIDTH_PX - PREVIEW_GAP_PX >= PREVIEW_GAP_PX
      ? row.left - PREVIEW_WIDTH_PX - PREVIEW_GAP_PX
      : row.right + PREVIEW_GAP_PX;
  const centred = row.top + row.height / 2 - PREVIEW_HEIGHT_PX / 2;
  const top = Math.min(Math.max(centred, PREVIEW_GAP_PX), window.innerHeight - PREVIEW_HEIGHT_PX - PREVIEW_GAP_PX);
  return { top, left };
}

/** A round icon button on a row: blue (red for Remove), dimmed until the row is pointed at. */
function RowButton({ label, onClick, tone, children }: { label: string; onClick: () => void; tone?: "cut"; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "relative flex size-8 items-center justify-center rounded-full transition-[opacity,color,background-color] duration-180 ease-table",
        "[@media(hover:hover)]:opacity-50 [@media(hover:hover)]:group-hover/row:opacity-100 focus-visible:opacity-100",
        // 44 px tall to a thumb without making the row taller.
        "after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
        "focus-visible:outline-2 focus-visible:outline-offset-2",
        tone === "cut"
          ? "text-destructive hover:bg-destructive/15 focus-visible:outline-destructive"
          : "text-primary hover:bg-primary/15 focus-visible:outline-primary",
      )}
    >
      {children}
    </button>
  );
}

/**
 * A card plate: one card as a strip, in the deckbuilder's decklist and on Done. The name and its cost sit over the
 * card's art, which fades in from the right, and what can be done to it sits at the end. Pointing at the plate (or
 * focusing it) floats the whole card beside it; pressing it enlarges the card (whose press opens `href`, the card's
 * page), or selects it where the plate is a choice
 * (`onSelect`). Without actions it is read-only, as on Done. `mark` edges it in the job's colour: a card cut (struck
 * through, unless `struck` is false) or added. Plates a visitor's action brings are painted in with an ink brush as
 * they come into view (`usePlateInk`). Memoised: in a long list only the plates whose own props changed re-render, so a
 * list passes stable callbacks (`usePlatePresence`'s `gone`, `useKeyedCallback`).
 */
export const CardPlate = memo(function CardPlate({
  card,
  quantity,
  commander = false,
  onRemove,
  onQuantity,
  onReplace,
  mark,
  struck = mark === "cut",
  onSelect,
  selected = false,
  found = false,
  showCost = true,
  slim = false,
  trailing,
  onSwipeAway,
  className,
  tourTarget,
  finish,
  printings,
  href,
  leaving = false,
  onGone,
}: {
  /** A filter hid it: it erases where it stands, then `onGone` (`usePlatePresence`). Shown again, it paints back in. */
  leaving?: boolean;
  onGone?: (() => void) | undefined;
  /** The card's page, opened from the enlarged card (not where the plate is a choice, `onSelect`). */
  href?: string | undefined;
  /**
   * The owned copy's finish: a foil or etched one glints over the row's art while the page scrolls, and shines and tilts
   * in the hover preview and the enlarged card.
   */
  finish?: Finish | undefined;
  /** Printings the enlarged card flips through (the collection's owned printings). */
  printings?: (() => ZoomPrintings | undefined) | undefined;
  /** The plate's `data-tour` id, for the tours: on the part a tap selects or enlarges, never the row's buttons. */
  tourTarget?: string | undefined;
  /** Extra content at the end of the row, in the actions cell (a price and a remove button on the shopping list). */
  trailing?: ReactNode;
  /** A finger dragging the row left past `SWIPE_AWAY_PX` calls this once; the row follows the finger until then. */
  onSwipeAway?: (() => void) | undefined;
  /** False leaves the mana cost off, where the plate is narrow and the name needs the room (a pair of plates on a phone). */
  showCost?: boolean;
  /** A shorter row for a list inside a panel (the Budget row): 44 px on a phone, the touch minimum, 36 px wider. */
  slim?: boolean;
  card: CardSummary;
  quantity: number;
  commander?: boolean;
  onRemove?: (() => void) | undefined;
  onQuantity?: ((quantity: number) => void) | undefined;
  onReplace?: (() => void) | undefined;
  mark?: "cut" | "add" | undefined;
  /** Strikes the name through: a cut card's default, off where the card is only proposed to go (Auto-Fix). */
  struck?: boolean;
  onSelect?: (() => void) | undefined;
  selected?: boolean;
  /** Found on Assemble: the plate dims and a green check (labelled "Found") leads the name. */
  found?: boolean;
  /** Placement from the list it sits in, e.g. a grid column. */
  className?: string | undefined;
}) {
  const name = displayName(card);
  // Inside a CardPrintings scope, the printing it names (v51).
  const art = useShownCard(card).images?.front.artCrop;
  const row = useRef<HTMLLIElement>(null);
  const timer = useRef<number | null>(null);
  const [preview, setPreview] = useState<{ top: number; left: number } | null>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const [dragX, setDragX] = useState(0);
  const ink = usePlateInk(row, card, art, leaving, onGone);

  const swipeHandlers = onSwipeAway
    ? {
        onPointerDownCapture: (e: ReactPointerEvent) => {
          if (e.pointerType === "touch") drag.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
        },
        onPointerMove: (e: ReactPointerEvent) => {
          const start = drag.current;
          if (!start || start.pointerId !== e.pointerId) return;
          const dx = e.clientX - start.x;
          // A mostly vertical drag is a scroll, not a swipe.
          if (Math.abs(e.clientY - start.y) > Math.abs(dx)) return;
          if (dx <= -SWIPE_AWAY_PX) {
            drag.current = null;
            setDragX(0);
            onSwipeAway();
          } else {
            setDragX(Math.min(0, dx));
          }
        },
        onPointerUp: () => {
          drag.current = null;
          setDragX(0);
        },
        onPointerCancel: () => {
          drag.current = null;
          setDragX(0);
        },
      }
    : {};

  function clearTimer() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }

  function show(delay: number) {
    clearTimer();
    timer.current = window.setTimeout(() => {
      if (row.current) setPreview(previewPosition(row.current.getBoundingClientRect()));
    }, delay);
  }

  function hide() {
    clearTimer();
    setPreview(null);
  }

  // The card is placed once, where the row was; a scroll moves the row out from under it, so it goes.
  useEffect(() => {
    if (!preview) return;
    const close = () => setPreview(null);
    window.addEventListener("scroll", close, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", close, { capture: true });
  }, [preview]);
  useEffect(() => clearTimer, []);

  const plate = (
    <>
      {art && (
        <span
          aria-hidden
          data-ink-art
          className={cn(
            "pointer-events-none absolute inset-y-0 right-0 w-3/5 [mask-image:linear-gradient(to_right,transparent,black_55%)]",
            found && FOUND_ART,
          )}
        >
          <Image src={art} alt="" fill unoptimized sizes="240px" className="object-cover object-[center_30%]" />
          {/* Inside the art, so its fade and the brush's painting reach the glint too. */}
          <FoilGlint finish={finish} />
        </span>
      )}
      {found && (
        <span className="relative flex size-5 shrink-0 items-center justify-center rounded-full bg-add text-(--paper)">
          <Check aria-hidden className="size-3.5" strokeWidth={3} />
          <span className="sr-only">Found:</span>
        </span>
      )}
      <span className={cn("relative flex min-w-0 items-center gap-2 shade-on-art", found ? FOUND_INK : "text-(--wood-ink)")}>
        {quantity > 1 && <span className="shrink-0 font-mono text-sm tabular-nums">{quantity}×</span>}
        <span data-ink-name className={cn("truncate text-sm font-semibold", struck && "line-through decoration-cut decoration-2")}>
          {name}
        </span>
        {commander && <Crown aria-label="Commander" className="size-4 shrink-0 text-(--wood-ink)/80" />}
        {showCost && <ManaCost cost={card.manaCost} className="text-sm" />}
        {card.gameChanger && (
          <span title="Game Changer" className="shrink-0 rounded-sm bg-gc-bg px-1 font-mono text-xs text-gc [text-shadow:none]">
            GC<span className="sr-only"> (Game Changer)</span>
          </span>
        )}
      </span>
    </>
  );
  const hasActions = Boolean(onQuantity || onReplace || onRemove || trailing);

  return (
    <li
      ref={row}
      // Erasing (a filter hid it): blank paper, not something to press, focus or read out.
      inert={leaving}
      className={cn(
        "group/row relative grid overflow-hidden rounded-lg border bg-sleeve",
        slim ? "h-11 sm:h-9" : "h-12",
        hasActions ? "grid-cols-[minmax(0,1fr)_auto]" : "grid-cols-1",
        selected ? "border-primary ring-1 ring-primary" : "border-seam",
        mark === "cut" && "border-l-4 border-l-cut",
        mark === "add" && "border-l-4 border-l-add",
        onSwipeAway && "touch-pan-y",
        glintTimeline(finish),
        className,
      )}
      style={dragX !== 0 ? { transform: `translateX(${dragX}px)` } : undefined}
      {...swipeHandlers}
      onPointerEnter={(e) => e.pointerType === "mouse" && show(PREVIEW_DELAY_MS)}
      onPointerLeave={hide}
      onPointerDown={hide}
      // Keyboard users get the same preview when they reach the row, not when a click focuses one of its buttons.
      onFocus={(e) => e.target.matches(":focus-visible") && show(0)}
      onBlur={hide}
    >
      {onSelect ? (
        <button
          type="button"
          data-tour={tourTarget}
          aria-pressed={selected || found}
          onClick={onSelect}
          className={cn(
            PLATE_AREA,
            "text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--wood-link)",
          )}
        >
          {plate}
        </button>
      ) : (
        <ZoomableCard
          card={card}
          hover={false}
          tourTarget={tourTarget}
          finish={finish}
          printings={printings}
          href={href}
          // A row doesn't lift under the pointer like a loose card: the floating preview is its hover.
          className={cn(PLATE_AREA, "[@media(hover:hover)]:hover:translate-y-0")}
        >
          {plate}
        </ZoomableCard>
      )}
      {hasActions && (
        <div data-ink-actions className="flex items-center gap-0.5 border-l border-seam bg-sleeve px-1">
          {onQuantity && (
            <>
              <RowButton label={`One fewer ${name}`} onClick={() => onQuantity(quantity - 1)}>
                <Minus aria-hidden className="size-4" />
              </RowButton>
              <span className="min-w-6 text-center font-mono text-sm" aria-label={`${quantity} copies`}>
                {quantity}
              </span>
              <RowButton label={`One more ${name}`} onClick={() => onQuantity(quantity + 1)}>
                <Plus aria-hidden className="size-4" />
              </RowButton>
            </>
          )}
          {onReplace && (
            <RowButton label={`Replace ${name}`} onClick={onReplace}>
              <Repeat2 aria-hidden className="size-4" />
            </RowButton>
          )}
          {onRemove && (
            <RowButton label={`Remove ${name}`} onClick={onRemove} tone="cut">
              <Trash2 aria-hidden className="size-4" />
            </RowButton>
          )}
          {trailing}
        </div>
      )}
      {preview &&
        createPortal(
          <div
            aria-hidden
            // A foil casts its own shadow, which moves with its tilt (`FoilCard`): one shadow, not two.
            className={cn("pointer-events-none fixed z-60", CARD_CORNERS, !reflects(finish) && "shadow-lift")}
            style={{ top: preview.top, left: preview.left, width: PREVIEW_WIDTH_PX }}
          >
            <FoilCard finish={finish} interactive>
              <DealtCard card={card} variant="normal" alt="" sizes={`${PREVIEW_WIDTH_PX}px`} eager alwaysTurn />
            </FoilCard>
          </div>,
          document.body,
        )}
      {ink}
    </li>
  );
});
