"use client";

import { useLayoutEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import type { Route } from "next";
import { ChevronRight } from "lucide-react";
import { cn } from "cn";
import { readUnsavedDeck, unsavedDeckHref, type UnsavedDeck } from "@/lib/built-deck";
import { commanderShortName } from "@/lib/cards";
import { FOCUS_RING } from "@/lib/constants";
import { BUILT_DECK_KEY, BUILT_DECK_VERSION, SAVED_MAX_AGE_MS } from "@/lib/deck-storage-keys";

/** Marks its place when a built deck is remembered here. Self-contained: its source runs as the browser parses the page. */
function holdPlace(el: HTMLElement, key: string, version: string, maxAgeMs: number): void {
  try {
    const kept = JSON.parse(localStorage.getItem(key) || "null");
    if (kept && kept.version === version && kept.savedAt > Date.now() - maxAgeMs) el.dataset.held = "";
  } catch {
    // Storage is blocked: nothing to offer.
  }
}
const HOLD_SCRIPT = `(${holdPlace.toString()})(document.currentScript.parentElement,${JSON.stringify(BUILT_DECK_KEY)},${JSON.stringify(BUILT_DECK_VERSION)},${SAVED_MAX_AGE_MS})`;

/**
 * "Continue your Krenko deck" over the build form, while this browser holds a built deck that was never saved: the one
 * way back to it for a player who left without tuning or saving (owner, 2026-12-26). It opens the deck as it was left,
 * and asks nothing of a player starting another. A pasted deck isn't offered here: Upgrade asks about that one.
 */
export function UnsavedDeckOffer() {
  /** Undefined until this browser has been asked, as in the server's HTML. */
  const [unsaved, setUnsaved] = useState<UnsavedDeck | null | undefined>(undefined);
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUnsaved(readUnsavedDeck());
  }, []);
  if (unsaved === undefined) {
    // The form is in the server's HTML: its place is held before the first paint, so the form is never pushed down.
    return (
      <div suppressHydrationWarning className="hidden min-h-14 data-held:block">
        <script
          type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: HOLD_SCRIPT }}
        />
      </div>
    );
  }
  if (!unsaved?.build) return null;
  const art = unsaved.commanders[0]?.images?.front.artCrop;
  return (
    <Link
      href={unsavedDeckHref(unsaved) as Route}
      className={cn(
        "group flex min-h-14 items-center gap-3 rounded-lg border border-primary/45 p-1.5 pr-3 font-semibold text-primary transition-colors duration-180 ease-table hover:border-primary",
        FOCUS_RING,
      )}
    >
      {art && <Image src={art} alt="" width={64} height={44} unoptimized className="h-11 w-16 shrink-0 rounded-md object-cover" />}
      <span className="min-w-0 flex-1 wrap-break-word">Continue your {commanderShortName(unsaved.commanders)} deck</span>
      <ChevronRight aria-hidden className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}
