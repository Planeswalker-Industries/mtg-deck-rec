"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { motion, useReducedMotion } from "motion/react";
import { ChevronRight, CircleCheck } from "lucide-react";
import type { CollectionTotals } from "@mtg/core/contract";
import { buttonVariants } from "@/components/ui/button";
import type { UnmatchedLine } from "@/lib/collection-store";
import { DISCOVER_HREF, RING_CHECK_GROW, SEAL_BUTTON, SEAL_OUTLINE_BUTTON } from "@/lib/constants";

export const UNMATCHED_SHOWN = 50;
/** The success check lands in this long: seen, and over before the line beside it is read. */
const CHECK_LAND_S = 0.3;

export const count = (n: number) => n.toLocaleString("en-US");

export interface Unmatched {
  lines: UnmatchedLine[];
  count: number;
}

/** How an unmatched line reads: an unreadable line has no name worth repeating. */
export const unmatchedLabel = (line: UnmatchedLine) =>
  `Line ${line.rowNo}: ${line.reason === "INVALID" ? "unreadable" : (line.name ?? "no card name")}`;

/**
 * What an import did, as the page's heading, with its check landing: past its size, then settled, as Deck stats' checks
 * do. The form is at the foot of the page, so the news scrolls into view when it is off screen.
 */
export function Landed({ text }: { text: string }) {
  const line = useRef<HTMLSpanElement>(null);
  const reduceMotion = useReducedMotion() ?? false;
  useEffect(() => {
    line.current?.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
    // Once per import, whatever the motion setting does later.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    // The margins keep it clear of the window's top and the ways on under it in view.
    <span ref={line} className="flex scroll-mt-24 scroll-mb-72 items-center gap-2">
      <motion.span
        aria-hidden
        className="shrink-0"
        initial={reduceMotion ? false : { opacity: 0, scale: RING_CHECK_GROW[0] }}
        animate={{ opacity: 1, scale: reduceMotion ? 1 : RING_CHECK_GROW }}
        transition={{ duration: reduceMotion ? 0 : CHECK_LAND_S, ease: "easeOut" }}
      >
        <CircleCheck className="size-8 text-success" />
      </motion.span>
      {text}
    </span>
  );
}

/** The lines an import couldn't match to a card, folded behind their count; nothing with none. */
export function UnmatchedList({ unmatched }: { unmatched: Unmatched | null }) {
  if (!unmatched || unmatched.count === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-semibold text-primary">
        {count(unmatched.count)} line{unmatched.count === 1 ? "" : "s"} didn&apos;t match a card
      </summary>
      <ul className="mt-2 flex flex-col gap-1 text-muted-foreground">
        {unmatched.lines.slice(0, UNMATCHED_SHOWN).map((line, index) => (
          <li key={`${line.rowNo}-${index}`}>{unmatchedLabel(line)}</li>
        ))}
      </ul>
      {unmatched.count > UNMATCHED_SHOWN && (
        <p className="mt-1 text-muted-foreground">and {count(unmatched.count - UNMATCHED_SHOWN)} more</p>
      )}
    </details>
  );
}

/** The saved collection: its size, what the last import left unmatched, and the ways on. */
export function CollectionSummary({
  totals,
  note,
  unmatched,
  success,
  fromDiscovery,
  deckHref,
  backLabel = "Back to your deck",
  onDiscover,
  children,
}: {
  totals: Pick<CollectionTotals, "uniqueCards" | "totalQuantity">;
  note: ReactNode;
  unmatched: Unmatched | null;
  success: string | null;
  /** The player is on the way to Discover, not to a deck. */
  fromDiscovery: boolean;
  /** The deck the player came from, which an import goes back to. */
  deckHref: Route | null;
  /** The way back there, named for what it does where that isn't a deck already on screen (the build start). */
  backLabel?: string | undefined;
  /** Discover is already under this: "Discover Decks" shows it instead of going there. */
  onDiscover?: (() => void) | undefined;
  /** More about the last import, under the ways on. */
  children?: ReactNode;
}) {
  // Where an import goes on to: back to the deck the player came from, else on to what the cards can build.
  const backHref = success ? deckHref : null;
  // The way on takes focus, so Enter carries on from an import that `success` announces. Each import clears it first.
  const wayOn = useRef<HTMLElement>(null);
  const takesFocus = (element: HTMLElement | null) => {
    wayOn.current = element;
  };
  useEffect(() => {
    if (success) wayOn.current?.focus({ preventScroll: true });
  }, [success]);
  const discoverBuilds = (
    <>
      Discover Decks
      <ChevronRight aria-hidden className="size-4 shrink-0" />
    </>
  );
  return (
    <section aria-labelledby="collection-summary" className="flex flex-col gap-4 border-t border-seam pt-4">
      <h2 id="collection-summary" className="sr-only">
        Saved collection
      </h2>
      {/* On screen it is the page's heading (`Landed`). */}
      {success && (
        <p role="status" className="sr-only">
          {success}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-3">
        <div>
          <dt className="text-sm text-muted-foreground">Uniques</dt>
          <dd className="font-mono text-2xl text-foreground">{count(totals.uniqueCards)}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Total cards</dt>
          <dd className="font-mono text-2xl text-foreground">{count(totals.totalQuantity)}</dd>
        </div>
      </dl>
      <p className="text-sm text-muted-foreground">{note}</p>
      <UnmatchedList unmatched={unmatched} />
      {/* Browse is the page's seal. After an import, Discover takes it, unless the player came from a deck: going back
          stays first then, with Discover after it. Clearing lives in the collection page's settings, behind a
          confirmation. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
        {backHref && (
          <Link ref={takesFocus} href={backHref} className={`${SEAL_BUTTON} max-sm:w-full`}>
            {backLabel}
          </Link>
        )}
        {success &&
          (onDiscover ? (
            <button ref={takesFocus} type="button" onClick={onDiscover} className={`${SEAL_BUTTON} max-sm:w-full`}>
              {discoverBuilds}
            </button>
          ) : (
            <Link
              {...(backHref ? {} : { ref: takesFocus })}
              href={DISCOVER_HREF as Route}
              className={`${backHref ? SEAL_OUTLINE_BUTTON : SEAL_BUTTON} max-sm:w-full`}
            >
              {discoverBuilds}
            </Link>
          ))}
        <Link href="/collection" className={`${success ? SEAL_OUTLINE_BUTTON : SEAL_BUTTON} max-sm:flex-1`}>
          Browse your collection
        </Link>
        {/* A player on the way to Discover came for that, not for a deck they already have. */}
        {!(success && fromDiscovery) && (
          <Link href="/upgrade" className={buttonVariants({ size: "lg", variant: "outline" })}>
            Use in the deck tool
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}
