"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { motion, useReducedMotion } from "motion/react";
import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { showPrinting, useCardPrintings, useShownCard, type CardPrintingMap } from "./card-printings";
import { CardBack } from "@/components/deck/card-back";
import { CardImage } from "./card-image";
import { cardAnimationsEnabled } from "@/lib/card-animations";
import { useNearViewport } from "@/lib/use-near-viewport";

/** How long a card takes to turn over once its face has loaded: quick enough not to hold up the next swipe. */
const DEAL_TURN_S = 0.4;
/** The turn's depth, as the homepage's falling cards use (`hero-pile.tsx`). */
const DEAL_PERSPECTIVE_PX = 800;
/** A card dealt face down, turned half a revolution. */
const FACE_DOWN_DEG = 180;

type CardImageProps = Omit<ComponentProps<typeof CardImage>, "ref" | "onLoad" | "onError">;

type DealtCardProps = CardImageProps & {
  /**
   * Classes for the card's frame, which holds the face and the back: its size and its place in a row (`w-12
   * shrink-0`). `className` styles the face alone (a glow, a faded look).
   */
  frameClassName?: string;
  /**
   * Turns over every time it is shown, a cached face included (owner, 2026-12-10): the journey's swipe cards and the
   * hover previews, where the turn is the feedback that a new card is up. Elsewhere (grids, lists) a cached face shows
   * at once, so a page of cards doesn't spin.
   */
  alwaysTurn?: boolean;
  /**
   * Requests the face only once the card comes near the window (`useNearViewport`), not when the page loads: for long
   * grids, so a page's main art isn't waiting behind screens of cards below it. Until then the card lies face down,
   * and with no script it stays so. Ignored for `eager` cards.
   */
  deferUntilNear?: boolean;
  /**
   * For a short row dealt one after another: null holds the card face down, and a number lets it turn that long after
   * it is set (its place in the row). A cached face still shows at once, as does any face with the turn switched off.
   */
  turnAfterMs?: number | null;
};

/** The image URL a `CardImage` with these props loads, or null where it shows its dashed placeholder. */
function imageSrc({ card, face = "front", variant = "normal" }: Pick<CardImageProps, "card" | "face" | "variant">): string | null {
  const set = face === "back" ? card.images?.back : card.images?.front;
  return set?.[variant] ?? null;
}

/**
 * Fetches the images of the cards a swipe would deal next, so they are in the browser's cache when dealt and show
 * their face at once. Call it from an effect or a timer, never while rendering.
 */
export function preloadCardImages(
  cards: readonly (CardSummary | null | undefined)[],
  printings: CardPrintingMap = new Map(),
  variant?: CardImageProps["variant"],
) {
  for (const card of cards) {
    const src = card ? imageSrc({ card: showPrinting(card, printings.get(card.id)), variant }) : null;
    if (src) new window.Image().src = src;
  }
}

/** `preloadCardImages` for a component: fetches again only when the list of images changes, not on every render. */
export function usePreloadCardImages(cards: readonly (CardSummary | null | undefined)[], variant?: CardImageProps["variant"]) {
  const printings = useCardPrintings();
  // Keyed by the URLs, never by the array: callers build it afresh each render.
  const srcs = cards.flatMap((card) => (card ? [imageSrc({ card: showPrinting(card, printings.get(card.id)), variant })] : [])).join(" ");
  useEffect(() => {
    for (const src of srcs.split(" ")) if (src) new window.Image().src = src;
  }, [srcs]);
}

/**
 * A card dealt face down, wherever cards are shown: the card back shows in place of the image while it loads, then
 * turns over to the face. An image already in the cache shows its face at once (or turns at once, `alwaysTurn`), and
 * with reduced motion or the account page's Card animations switch off (`cardAnimationsEnabled`) the face replaces the back
 * with no turn. A card with no image shows `CardImage`'s placeholder, never the back.
 *
 * Face down, the back lies over the face while it loads; once the card has turned the back is gone, so the artist and
 * copyright line shows.
 */
export function DealtCard({ frameClassName, ...props }: DealtCardProps) {
  // Keyed by the image the scope shows (v51), so a printing that arrives late deals the card afresh.
  const src = imageSrc({ ...props, card: useShownCard(props.card) });
  if (!src) return <CardImage {...props} className={cn(frameClassName, props.className)} />;
  // A new card is dealt afresh: keyed by its image, so a browse to the next card lays it face down again.
  return <FaceDown key={src} frameClassName={frameClassName} {...props} />;
}

function FaceDown({
  className,
  frameClassName,
  sizes,
  alwaysTurn = false,
  deferUntilNear = false,
  turnAfterMs = 0,
  ...props
}: DealtCardProps) {
  const image = useRef<HTMLImageElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const near = useNearViewport(frame, !deferUntilNear || props.eager === true);
  /** down: the back shows, the face loading under it; turning: the face has loaded and turns over; up: the face shows. */
  const [state, setState] = useState<"down" | "turning" | "up">("down");
  const reduceMotion = useReducedMotion() ?? false;

  // A cached image is complete before the first paint: show its face with no turn, or turn it at once (`alwaysTurn`).
  // A deferred face is checked again when it mounts. The Card animations switch is read here and in `turn`, when the
  // card turns, not while rendering: a render that hydrates server HTML would see the server's "on".
  useLayoutEffect(() => {
    const img = image.current;
    if (img?.complete && img.naturalWidth > 0) setState(alwaysTurn && !reduceMotion && cardAnimationsEnabled() ? "turning" : "up");
  }, [alwaysTurn, near, reduceMotion]);

  /** The face is in and waits only for its place in the row (`turnAfterMs`). */
  const [ready, setReady] = useState(false);
  // A face that fails to load turns over too, so its alt text shows rather than a back that never turns.
  const turn = () => {
    const still = reduceMotion || !cardAnimationsEnabled();
    if (!still && turnAfterMs !== 0) setReady(true);
    else setState((s) => (s === "down" ? (still ? "up" : "turning") : s));
  };
  useEffect(() => {
    if (!ready || turnAfterMs === null) return;
    const timer = window.setTimeout(() => setState((s) => (s === "down" ? "turning" : s)), turnAfterMs);
    return () => window.clearTimeout(timer);
  }, [ready, turnAfterMs]);

  // The card is 3D only while it turns: a flat card is no compositor layer of its own, so a grid of a thousand cards
  // stays cheap to draw (each 3D card re-layered every frame while a collection's grid filled in). Face down, the back
  // lies over the face, which loads unseen; the turn starts from the same look, half a revolution round.
  const turning = state === "turning";
  return (
    <motion.div
      ref={frame}
      data-dealt={state === "down" ? "down" : "up"}
      // While it turns over: a foil's light waits for the face (`foil-card.module.css`).
      data-dealt-turning={turning ? "" : undefined}
      className={cn("grid", frameClassName)}
      style={turning ? { transformStyle: "preserve-3d", transformPerspective: DEAL_PERSPECTIVE_PX } : undefined}
      initial={false}
      animate={{ rotateY: turning ? [FACE_DOWN_DEG, 0] : 0 }}
      transition={{ duration: turning ? DEAL_TURN_S : 0 }}
      // Only the turn's own end lays the card flat (its keyframes): the frame's first, instant move to 0 finishes a frame
      // late, after a cached face has already started turning, and would end the turn before it showed.
      onAnimationComplete={(done) => {
        if (typeof done === "object" && "rotateY" in done && Array.isArray(done.rotateY)) setState("up");
      }}
    >
      {near && (
        <CardImage
          {...props}
          ref={image}
          sizes={sizes}
          onLoad={turn}
          onError={turn}
          className={cn("[grid-area:1/1]", turning && "backface-hidden", className, state === "down" && "opacity-0")}
        />
      )}
      {state !== "up" && (
        <CardBack
          sizes={sizes}
          eager
          className={cn("shadow-none [grid-area:1/1]", turning && "backface-hidden [transform:rotateY(180deg)]")}
        />
      )}
    </motion.div>
  );
}
