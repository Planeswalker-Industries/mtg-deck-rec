"use client";

import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ChevronLeft, ChevronRight, RotateCcw, Smartphone, X, ZoomIn } from "lucide-react";
import { useReducedMotion } from "motion/react";
import type { CardSummary, Finish } from "@mtg/core/contract";
import { cn } from "cn";
import { useShownCard } from "./card-printings";
import { FoilCard, useTiltSensor } from "./foil-card";
import { DealtCard } from "./dealt-card";
import { displayName } from "@/lib/cards";
import { leaveOverlays, useCloseOnBack } from "@/lib/close-on-back";
import { FOCUS_RING, FOCUS_RING_ON_DARK } from "@/lib/constants";

/** How long a mouse has to rest on a card before it opens by itself. */
const HOVER_DELAY_MS = 450;
/** A press held longer than this is someone holding the card (deciding which way to swipe), not a tap to enlarge it. */
const TAP_MAX_MS = 350;

/** How long after a dismissal a click is taken as the dismissing press's leftover, not a new request to open. */
const DISMISS_CLICK_GRACE_MS = 400;

/** A horizontal drag at least this long on the enlarged card flips to the next printing, not a tap that closes it. */
const SWIPE_MIN_PX = 40;

/** A press on a foil that moves at least this far is tilting it, not a tap: a still finger wobbles a few pixels. */
const TILT_MIN_PX = 8;

/**
 * The magnifier in a card's top-left corner: an onyx dot with a brass glass, as on the wood (espresso, `--primary`,
 * would vanish on the dark ground). Always shown where there is no hover (touch); a mouse reveals it on hover.
 */
const MAGNIFIER = cn(
  "absolute top-2 left-2 z-10 flex size-8 items-center justify-center rounded-full bg-(--wood-bar)/80 text-(--wood-link)",
  "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/zoom:opacity-100",
);

/** One printing the enlarged card can show: the card as that printing, and the line under it saying which it is. */
export interface ZoomPrinting {
  finish?: Finish;
  card: CardSummary;
  label: string;
}

/**
 * The printings an enlarged card can flip through with ‹ › (a click, a swipe or the arrow keys), starting at
 * `index`. `onPick` hears the one showing when the card closes, if it isn't the one it opened on.
 */
export interface ZoomPrintings {
  options: ZoomPrinting[];
  index: number;
  onPick: (index: number) => void;
}

/** When an enlarged card was last dismissed: the click a dismissing tap leaves behind must not open it again. */
let dismissedAt = 0;

/**
 * Marks the enlarged-card layer, so a modal it opens over (the replacement sheet) can tell a press on it from a press
 * outside the modal, which would close the modal. See `isCardZoomEvent`.
 */
const ZOOM_LAYER_ATTRIBUTE = "data-card-zoom";

/** For a Radix modal's `onInteractOutside`: true when the press landed on an enlarged card, which must not close it. */
export function isCardZoomEvent(event: { target: EventTarget | null }): boolean {
  return event.target instanceof Element && event.target.closest(`[${ZOOM_LAYER_ATTRIBUTE}]`) !== null;
}

/**
 * Wraps a card so it can be seen bigger. A mouse resting on it opens after a moment either way; `trigger` decides what
 * a press does:
 *
 * - `"tap"` (default): a click or tap on the card opens it at once. For cards that do nothing else when pressed, like
 *   the ones in the swipe view and the replacement sheet.
 * - `"icon"`: the card keeps its own press (opening the replacement sheet, picking an option), and a magnifier button
 *   in its top-left corner opens it instead. Put it around the whole pressable pocket, not inside it: the magnifier is a
 *   button of its own and can't sit inside another.
 *
 * `href` is the card's page. A card with one enlarges like any other, and its page opens from the enlarged card: a
 * press on the art, or the Card page button beside Close.
 *
 * The enlarged card fills a dimmed layer over everything, so the press that dismisses it can't reach the card
 * underneath and swipe it by accident. Arrow keys and Escape are swallowed while it's up, for the same reason.
 */
export function ZoomableCard({
  card,
  children,
  className,
  trigger = "tap",
  face = "front",
  hover = true,
  tourTarget,
  finish,
  printings,
  href,
  magnifier = false,
  overArt = false,
}: {
  card: CardSummary;
  children: ReactNode;
  className?: string;
  /** The card's page, opened from the enlarged card (pressed open, not the hover preview). */
  href?: string | undefined;
  /**
   * Shows the magnifier on a `"tap"` card too, as a sign only: a press on it enlarges the card like a press anywhere
   * else on it. For a pocket among pockets with their own press, which show the magnifier as a button.
   */
  magnifier?: boolean;
  /**
   * An `"icon"` card's magnifier in the art's lower right corner, not over the card's name: for a card with little else
   * around it, whose printed name and cost are worth reading (`SwapPair`). It clears the type line under the art.
   */
  overArt?: boolean;
  /** The card's `data-tour` id, for the tours (tap trigger only). */
  tourTarget?: string | undefined;
  trigger?: "tap" | "icon";
  /** Which face to enlarge, for a double-faced card shown on its back. */
  face?: "front" | "back";
  /**
   * Whether a resting mouse opens it. Off inside a scrolling panel (the deckbuilder's search results): the layer
   * locks page scroll, the scrollbar under the pointer vanishes, and the pointer never "leaves", so the card stayed up
   * until Escape. A click or tap still opens it.
   */
  hover?: boolean;
  /** The owned copy's finish: a foil or etched card shines and tilts once enlarged. */
  finish?: Finish | undefined;
  /**
   * Printings to flip through once enlarged by a press (the collection's owned printings). A function, so a grid of a
   * thousand cards builds them only for the card that opens.
   */
  printings?: (() => ZoomPrintings | undefined) | undefined;
}) {
  /**
   * How it was opened decides how it closes. A hovered card follows the mouse away, so its enlarged copy lets the
   * pointer through: covering the card would fire pointerleave and shut it again at once. A clicked or tapped one is
   * solid and closes on the next press, which is what keeps that press off the card underneath.
   */
  const [openBy, setOpenBy] = useState<"hover" | "press" | null>(null);
  const open = openBy !== null;
  const timer = useRef<number | null>(null);
  /**
   * This visit of the mouse has started its preview, or pressed the card, so no more is started until it leaves. The
   * preview starts from the first real move over the card, not from arriving: a card dealt under a mouse at rest (a press
   * that changed the view) was not pointed at, and gets no enter event it could rely on.
   */
  const visited = useRef(false);
  /** When the current press started, or null when no button or finger is down. */
  const pressedAt = useRef<number | null>(null);

  function clearTimer() {
    if (timer.current === null) return;
    window.clearTimeout(timer.current);
    timer.current = null;
  }

  /** `byPointer`: the press that closed it leaves a click behind, which must not reopen the card. */
  function setOpen(next: "hover" | "press" | null, byPointer = false) {
    if (next === null && byPointer) dismissedAt = Date.now();
    setOpenBy(next);
  }

  useEffect(() => clearTimer, []);

  const name = displayName(card);

  const hoverHandlers = {
    onPointerDown: () => {
      // A card being held, as when it is dragged in the swipe view or pressed to open the replacement sheet, never
      // opens: the hover timer would otherwise run out mid-press and dim the view. A hover-opened copy closes too.
      pressedAt.current = Date.now();
      visited.current = true;
      clearTimer();
      if (openBy === "hover") setOpen(null);
    },
    onPointerMove: (e: PointerEvent) => {
      if (!hover || visited.current || e.pointerType !== "mouse" || open || e.buttons !== 0) return;
      if (e.movementX === 0 && e.movementY === 0) return;
      visited.current = true;
      clearTimer();
      timer.current = window.setTimeout(() => setOpen("hover"), HOVER_DELAY_MS);
    },
    onPointerLeave: (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      visited.current = false;
      clearTimer();
      if (openBy === "hover") setOpen(null);
    },
  };

  return (
    <>
      {trigger === "tap" ? (
        <div
          role="button"
          tabIndex={0}
          aria-label={`Enlarge ${name}`}
          data-tour={tourTarget}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            setOpen("press");
          }}
          className={cn(
            // A pressable card: blue focus ring and a slight lift under a mouse, never blue on the card itself.
            "cursor-zoom-in transition-transform duration-180 ease-table [@media(hover:hover)]:hover:-translate-y-0.5",
            FOCUS_RING,
            magnifier && "group/zoom relative",
            className,
          )}
          {...hoverHandlers}
          onClick={() => {
            clearTimer();
            const heldFor = pressedAt.current === null ? 0 : Date.now() - pressedAt.current;
            pressedAt.current = null;
            if (Date.now() - dismissedAt < DISMISS_CLICK_GRACE_MS || heldFor > TAP_MAX_MS) return;
            setOpen("press");
          }}
        >
          {children}
          {magnifier && (
            <span aria-hidden className={cn(MAGNIFIER, "pointer-events-none [@media(hover:hover)]:group-focus-visible/zoom:opacity-100")}>
              <ZoomIn className="size-4" />
            </span>
          )}
        </div>
      ) : (
        <div className={cn("group/zoom relative", className)} {...hoverHandlers}>
          {children}
          {/*
            Top left, over the card name (every pocket repeats the name under the image), not top right, where the mana
            cost is shown nowhere else. Never the bottom: Scryfall asks for the artist and copyright line to stay
            visible. Always shown where there is no hover (touch); a mouse reveals it on hover, and keyboard focus too.
          */}
          <button
            type="button"
            aria-label={`Enlarge ${name}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              clearTimer();
              setOpen("press");
            }}
            className={cn(
              MAGNIFIER,
              overArt && "top-auto right-[8%] bottom-[47%] left-auto",
              // A 44 px touch target around the 32 px dot, so the dot stays small over the card name.
              "after:absolute after:-inset-1.5 after:content-['']",
              FOCUS_RING_ON_DARK,
              "[@media(hover:hover)]:focus-visible:opacity-100",
            )}
          >
            <ZoomIn aria-hidden className="size-4" />
          </button>
        </div>
      )}

      {open && (
        <CardZoomLayer
          card={card}
          face={face}
          passThrough={openBy === "hover"}
          finish={finish}
          printings={openBy === "press" ? printings?.() : undefined}
          href={openBy === "press" ? href : undefined}
          onClose={(byPointer) => setOpen(null, byPointer)}
        />
      )}
    </>
  );
}

/**
 * The enlarged card on its dimmed layer, put in the body. A press on the layer closes it; the press is swallowed so it
 * never reaches the card underneath. `footer` takes the Close button's place (a tap anywhere else closes), and presses
 * inside it stay there. `passThrough` is the hover-opened copy, which lets the pointer through. `href` makes the card
 * itself a link to its page, with a Card page button beside Close; ctrl- or cmd-click opens it in a new tab as usual.
 */
export function CardZoomLayer({
  card,
  face = "front",
  passThrough = false,
  footer,
  finish,
  printings,
  href,
  onClose,
}: {
  card: CardSummary;
  face?: "front" | "back";
  passThrough?: boolean;
  footer?: ReactNode;
  /** The card's page: pressing the enlarged card opens it. Ignored on the hover-opened copy, which no press reaches. */
  href?: string | undefined;
  finish?: Finish | undefined;
  printings?: ZoomPrintings | undefined;
  /** `byPointer`: closed by a press, whose leftover click must not reopen the card. */
  onClose: (byPointer: boolean) => void;
}) {
  const [index, setIndex] = useState(printings?.index ?? 0);
  const options = printings?.options ?? [];
  const flippable = options.length > 1;
  const showing = flippable ? (options[index] ?? options[0]) : undefined;
  // Inside a CardPrintings scope, the printing it names (v51), unless the zoom flips through printings of its own.
  const scoped = useShownCard(card);
  const router = useRouter();
  const pageHref = passThrough ? undefined : href;
  const collectionZoom = finish !== undefined || options.some((p) => p.finish !== undefined);
  const shownFinish = showing?.finish ?? finish;
  const reflective = shownFinish === "foil" || shownFinish === "etched";
  const shownCard = showing?.card ?? scoped;
  const [turned, setTurned] = useState(false);
  const canTurn = collectionZoom && !passThrough && Boolean(shownCard.images?.back);
  // The phone's tilt moves an opened foil once the browser allows it; where it asks first, a control asks (never on open).
  const tiltSensor = useTiltSensor();
  const reduceMotion = useReducedMotion() ?? false;
  const askForTilt = reflective && !passThrough && !reduceMotion ? tiltSensor.ask : undefined;
  const shownFace = canTurn && turned ? "back" : face;
  const layer = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // A hover preview leaves focus alone. A collection zoom opened deliberately owns Tab until dismissed.
  useEffect(() => {
    if (!collectionZoom || passThrough) return;
    const previous = document.activeElement;
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [collectionZoom, passThrough]);

  const name = displayName(card);
  // Closing hands the printing showing to onPick first, whichever way it closes (a press, Escape, Back).
  const close = useRef(onClose);
  const latest = useRef({ index, printings });
  useEffect(() => {
    latest.current = { index, printings };
    close.current = (byPointer: boolean) => {
      if (printings && index !== printings.index) printings.onPick(index);
      onClose(byPointer);
    };
  });
  const step = (by: number) => setIndex((i) => (i + by + options.length) % options.length);
  const stepRef = useRef(step);
  useEffect(() => {
    stepRef.current = step;
  });
  /**
   * Where a press on the layer started, to tell a swipe from a tap, and whether it has moved far enough to tilt a foil;
   * `swiped` swallows the click a swipe or a tilt leaves.
   */
  const press = useRef<{ x: number; y: number; start: number; moved: boolean } | null>(null);
  const swiped = useRef(false);
  useEffect(() => {
    // Capture, so the swipe view's arrow keys never fire while the enlarged card is up, and Escape closes the card
    // rather than the sheet it was opened over. With printings to flip, the arrow keys flip them.
    function onKey(e: KeyboardEvent) {
      if (e.key === "Tab" && collectionZoom && !passThrough) {
        const controls = layer.current?.querySelectorAll<HTMLElement>('button, a:not([tabindex="-1"])');
        if (!controls?.length) return;
        const first = controls[0]!;
        const last = controls[controls.length - 1]!;
        if (document.activeElement !== (e.shiftKey ? first : last)) return;
        (e.shiftKey ? last : first).focus();
      } else if (e.key === "Escape") close.current(false);
      else if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      else if ((latest.current.printings?.options.length ?? 0) > 1) stepRef.current(e.key === "ArrowLeft" ? -1 : 1);
      e.stopPropagation();
      e.preventDefault();
    }
    window.addEventListener("keydown", onKey, true);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = previousOverflow;
    };
  }, [collectionZoom, passThrough]);
  // A hover-opened copy follows the mouse; only a pressed-open card is something Back should close.
  useCloseOnBack(!passThrough, () => close.current(false));
  const dismiss = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    close.current(true);
  };
  /**
   * A press on the card or the Card page button: it never reaches the layer, which would close the card. A plain click
   * replaces the enlarged card's history entry with the card's page, so Back returns to the list; a click that opens a
   * new tab is left to the browser, and the card stays up. A mouse swipe that flipped the printing is no press.
   */
  const openPage = (e: MouseEvent<HTMLAnchorElement>) => {
    e.stopPropagation();
    if (pageHref === undefined || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    leaveOverlays(() => router.replace(pageHref as Route));
  };
  // Only a card opened on purpose flashes and follows the phone's tilt: a mouse browsing a grid opens copy after copy,
  // which must not flash in turn.
  const enlarged = (
    <FoilCard finish={shownFinish} interactive flash={!passThrough} sensor={!passThrough} onDark>
      <DealtCard
        key={shownCard.images?.front.large ?? shownCard.id}
        card={shownCard}
        face={shownFace}
        variant="large"
        alt={canTurn && shownFace === "back" ? `${name}, back face, enlarged` : `${name}, enlarged`}
        sizes="(max-width: 480px) 90vw, 384px"
        eager
        alwaysTurn
      />
    </FoilCard>
  );
  // Into the body: the swipe view animates cards with transforms, and a transformed ancestor would make this "fixed"
  // layer cover only the card itself, letting a dismissing press through to whatever sits below.
  return createPortal(
    <div
      ref={layer}
      role="dialog"
      aria-modal="true"
      aria-label={`${name}, enlarged`}
      {...{ [ZOOM_LAYER_ATTRIBUTE]: "" }}
      // Closing waits for the click: unmounting on pointerdown would hand the click that follows to whatever the
      // layer was covering. The pointer events are swallowed so the card below never starts a drag.
      onPointerDown={(e) => e.stopPropagation()}
      onPointerDownCapture={(e) => {
        if (!e.isPrimary || (!reflective && !flippable)) return;
        press.current = { x: e.clientX, y: e.clientY, start: e.timeStamp, moved: false };
        swiped.current = false;
      }}
      onPointerMoveCapture={(e) => {
        const from = press.current;
        if (!reflective || !e.isPrimary || !from || Math.hypot(e.clientX - from.x, e.clientY - from.y) <= TILT_MIN_PX) return;
        from.moved = true;
        swiped.current = true;
      }}
      onPointerCancel={() => {
        press.current = null;
      }}
      onPointerUpCapture={(e) => {
        const from = press.current;
        if (!e.isPrimary || !from) return;
        press.current = null;
        // A foil held and slid belongs to the finger, even if the gesture started on a control: it tilted, so it neither
        // flips the printing nor presses anything. A finger held still is still a press, so a slow tap on Close works.
        if (reflective && e.pointerType !== "mouse" && from.moved && e.timeStamp - from.start >= TAP_MAX_MS) return;
        const dx = e.clientX - from.x;
        if (!flippable || Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(e.clientY - from.y)) return;
        swiped.current = true;
        step(dx < 0 ? 1 : -1);
      }}
      onClickCapture={(e) => {
        if (!swiped.current || e.detail === 0) return;
        swiped.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
      onContextMenu={
        reflective
          ? (e) => {
              if ("pointerType" in e.nativeEvent && e.nativeEvent.pointerType === "touch") e.preventDefault();
            }
          : undefined
      }
      onTouchStart={(e) => e.stopPropagation()}
      onClick={dismiss}
      className={cn(
        "fixed inset-0 z-70 overflow-y-auto overscroll-contain bg-(--wood-bar)/85",
        // Without a footer nothing in the layer scrolls, and a touch must not pan the page.
        footer === undefined && "touch-none",
        reflective && "select-none [-webkit-touch-callout:none]",
        // A Radix modal turns pointer events off on the body; a pressed-open card has to take them back.
        passThrough ? "pointer-events-none" : "pointer-events-auto",
      )}
    >
      <div className="flex min-h-full flex-col items-center justify-center gap-3 p-4">
        <div className="relative flex items-center gap-2">
          {flippable && <FlipButton label="Previous printing" onFlip={() => step(-1)} icon={ChevronLeft} />}
          <div
            className={cn(
              "max-h-[78dvh] [&_img]:mx-auto [&_img]:max-h-[78dvh] [&_img]:w-auto",
              // The ‹ › take their room from the card's width on a phone.
              collectionZoom
                ? flippable
                  ? "w-[min(24rem,100vw_-_7.5rem,(100dvh_-_11rem)*0.71)]"
                  : "w-[min(24rem,90vw,(100dvh_-_8rem)*0.71)]"
                : flippable
                  ? "w-[min(72vw,24rem)]"
                  : "w-[min(90vw,24rem)]",
            )}
          >
            {pageHref === undefined ? (
              enlarged
            ) : (
              // Keyboard users reach the page through the Card page button; this is the same link for a pointer.
              <Link
                href={pageHref as Route}
                tabIndex={-1}
                aria-label={`${name} card page`}
                draggable={false}
                onClick={openPage}
                className="block cursor-pointer"
              >
                {enlarged}
              </Link>
            )}
          </div>
          {flippable && <FlipButton label="Next printing" onFlip={() => step(1)} icon={ChevronRight} />}
        </div>
        {showing && (
          <p aria-live="polite" className="text-center text-sm text-(--wood-ink)">
            {showing.label}
            <span className="text-(--wood-ink)/70">
              {" "}
              · {index + 1} of {options.length}
            </span>
          </p>
        )}
        {(reflective || (collectionZoom && flippable)) && !passThrough && (
          <p className={cn("text-center text-sm text-(--wood-ink)", !reflective && "invisible", showing && "motion-reduce:hidden")}>
            {!showing && (shownFinish === "foil" ? "Foil" : "Etched")}
            <span className="motion-reduce:hidden">
              {!showing && " · "}
              <span className="[@media(hover:hover)]:hidden">
                {tiltSensor.following ? "Tilt your phone, or hold and slide" : "Hold and slide anywhere to tilt"}
              </span>
              <span className="[@media(hover:none)]:hidden">Move your pointer to tilt</span>
            </span>
          </p>
        )}
        {footer !== undefined ? (
          <div className="w-[min(90vw,24rem)]" onClick={(e) => e.stopPropagation()}>
            {footer}
          </div>
        ) : (
          !passThrough && (
            // Tilt with your phone joins Close, Show back and Card page only until the player answers; on a phone it wraps
            // onto a line of its own rather than squeezing the others. The row gap keeps the 44 px touch targets apart.
            <div className={cn("flex flex-wrap items-center justify-center gap-2 gap-y-3", canTurn && "max-[360px]:[&>*]:px-2")}>
              <button ref={closeButton} type="button" onClick={dismiss} className={LAYER_BUTTON}>
                <X aria-hidden className="size-4" />
                Close
              </button>
              {canTurn && (
                <button
                  type="button"
                  className={LAYER_BUTTON}
                  onClick={(event) => {
                    event.stopPropagation();
                    setTurned(!turned);
                  }}
                >
                  <RotateCcw aria-hidden className="size-4 max-[360px]:hidden" />
                  {turned ? "Show front" : "Show back"}
                </button>
              )}
              {pageHref !== undefined && (
                <Link href={pageHref as Route} onClick={openPage} className={LAYER_BUTTON}>
                  Card page
                  <ArrowRight aria-hidden className="size-4" />
                </Link>
              )}
              {/* Last, so on a phone it is the one that wraps and the usual three keep their line. */}
              {askForTilt && (
                <button
                  type="button"
                  className={LAYER_BUTTON}
                  onClick={(event) => {
                    event.stopPropagation();
                    // The control goes once pressed: keep a keyboard player's focus inside the layer.
                    if (document.activeElement === event.currentTarget) closeButton.current?.focus({ preventScroll: true });
                    askForTilt();
                  }}
                >
                  <Smartphone aria-hidden className="size-4" />
                  Tilt with your phone
                </button>
              )}
            </div>
          )
        )}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Close and Card page under the enlarged card: brass on an onyx pill, as on the wood. The pill is 32 px tall; the
 * stretched `after:` keeps a 44 px touch target without making it bigger.
 */
const LAYER_BUTTON = cn(
  FOCUS_RING_ON_DARK,
  "relative flex items-center gap-1.5 rounded-full bg-(--wood-bar)/80 px-3 py-1.5 text-sm text-(--wood-link)",
  "after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
);

/** A ‹ or › beside the enlarged card: an onyx dot with a brass chevron, as the magnifier, a full touch target. */
function FlipButton({ label, onFlip, icon: Icon }: { label: string; onFlip: () => void; icon: typeof ChevronLeft }) {
  return (
    <button
      type="button"
      aria-label={label}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onFlip();
      }}
      className={`${FOCUS_RING_ON_DARK} flex size-11 shrink-0 items-center justify-center rounded-full bg-(--wood-bar)/80 text-(--wood-link)`}
    >
      <Icon aria-hidden className="size-6" />
    </button>
  );
}
