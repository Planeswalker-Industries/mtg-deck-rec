"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { CardSummary } from "@mtg/core/contract";
import { DealtCard } from "./dealt-card";
import { CARD_CORNERS } from "@/lib/constants";

/** The floating card: the `normal` image's own width at half size, so it stays sharp. */
const PREVIEW_WIDTH_PX = 244;
/** Scryfall cards are 488×680; the preview keeps that shape. */
const PREVIEW_HEIGHT_PX = Math.round((PREVIEW_WIDTH_PX * 680) / 488);
/** Space between the anchor and the floating card, and between the card and the window edge. */
const PREVIEW_GAP_PX = 12;
/** A pointer passing over a list shouldn't flicker a card up for every row it crosses. */
const PREVIEW_DELAY_MS = 120;

/**
 * Where the preview goes: to the left of the anchor (a decklist is the right half, and the saved deck's plate sits on
 * the right, so the card lands over the other side), or to its right when there is no room, and never past the top or
 * bottom of the window.
 */
function previewPosition(anchor: DOMRect): { top: number; left: number } {
  const left =
    anchor.left - PREVIEW_WIDTH_PX - PREVIEW_GAP_PX >= PREVIEW_GAP_PX
      ? anchor.left - PREVIEW_WIDTH_PX - PREVIEW_GAP_PX
      : anchor.right + PREVIEW_GAP_PX;
  const centred = anchor.top + anchor.height / 2 - PREVIEW_HEIGHT_PX / 2;
  const top = Math.min(Math.max(centred, PREVIEW_GAP_PX), window.innerHeight - PREVIEW_HEIGHT_PX - PREVIEW_GAP_PX);
  return { top, left };
}

/**
 * The hover preview: pointing a mouse at the anchor (or reaching it with the keyboard) floats the whole card beside
 * it, after a short delay. A press, the pointer leaving, blur or any scroll puts it away. Touch never shows it: a tap
 * is the anchor's own (a plate enlarges the card). Spread `handlers` on the anchor and render `layer` anywhere inside
 * it (it portals to the body). `CardPlate` uses it on its row; `CardHoverPreview` wraps anything else.
 */
export function useCardHoverPreview(card: CardSummary, anchor: RefObject<HTMLElement | null>) {
  const timer = useRef<number | null>(null);
  const [preview, setPreview] = useState<{ top: number; left: number } | null>(null);

  function clearTimer() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }

  function show(delay: number) {
    clearTimer();
    timer.current = window.setTimeout(() => {
      if (anchor.current) setPreview(previewPosition(anchor.current.getBoundingClientRect()));
    }, delay);
  }

  function hide() {
    clearTimer();
    setPreview(null);
  }

  // The card is placed once, where the anchor was; a scroll moves the anchor out from under it, so it goes.
  useEffect(() => {
    if (!preview) return;
    const close = () => setPreview(null);
    window.addEventListener("scroll", close, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", close, { capture: true });
  }, [preview]);
  useEffect(() => clearTimer, []);

  const handlers = {
    onPointerEnter: (e: { pointerType: string }) => {
      if (e.pointerType === "mouse") show(PREVIEW_DELAY_MS);
    },
    onPointerLeave: hide,
    onPointerDown: hide,
    // Keyboard users get the same preview when they reach the anchor, not when a click focuses something inside it.
    onFocus: (e: { target: Element }) => {
      if (e.target.matches(":focus-visible")) show(0);
    },
    onBlur: hide,
  };

  const layer =
    preview &&
    createPortal(
      <div
        aria-hidden
        className={`pointer-events-none fixed z-60 ${CARD_CORNERS} shadow-lift`}
        style={{ top: preview.top, left: preview.left, width: PREVIEW_WIDTH_PX }}
      >
        <DealtCard card={card} variant="normal" alt="" sizes={`${PREVIEW_WIDTH_PX}px`} eager alwaysTurn />
      </div>,
      document.body,
    );

  return { handlers, layer };
}

/** `useCardHoverPreview` on a plain box: wrap anything that shows a card (the saved deck's commander plate). */
export function CardHoverPreview({ card, className, children }: { card: CardSummary; className?: string; children: ReactNode }) {
  const anchor = useRef<HTMLDivElement>(null);
  const { handlers, layer } = useCardHoverPreview(card, anchor);
  return (
    <div ref={anchor} className={className} {...handlers}>
      {children}
      {layer}
    </div>
  );
}
