"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleCheck } from "lucide-react";
import { TEXT_LINK } from "@/lib/constants";

/** How long the toast stays: long enough to read one short line and reach its link. */
const BUILT_COPY_TOAST_MS = 4000;

/** Nothing to subscribe to: `useSyncExternalStore` only tells the server render from the client one here. */
const subscribeNothing = () => () => {};

/**
 * Says so once when Assemble's BUILT! has just made this deck (another player's, copied and marked built) and opened
 * it with `?built=copy`. The param goes at once, so a reload doesn't repeat it; the toast stays for its own time.
 * Portalled to <body>; the live region stays mounted so a screen reader hears it.
 */
export function BuiltCopyToast({ show, deckPath }: { show: boolean; deckPath: string }) {
  const router = useRouter();
  const [shown, setShown] = useState(show);
  const mounted = useSyncExternalStore(
    subscribeNothing,
    () => true,
    () => false,
  );

  // Drop the param once. Its own effect: the replace re-renders the page with `show` false, which mustn't end the timer.
  const cleared = useRef(false);
  useEffect(() => {
    if (!show || cleared.current) return;
    cleared.current = true;
    router.replace(deckPath as Route, { scroll: false });
  }, [show, deckPath, router]);

  useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(() => setShown(false), BUILT_COPY_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  if (!mounted) return null;
  return createPortal(
    <div role="status" className="pointer-events-none fixed inset-x-4 bottom-4 z-50 mx-auto max-w-sm">
      {shown && (
        <p className="pointer-events-auto flex items-center justify-center gap-2 rounded-lg border border-seam bg-sleeve px-3 py-2 text-sm shadow-lift">
          <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
          <span>
            BUILT! This copy is in{" "}
            <Link href="/decks" className={TEXT_LINK}>
              My Decks
            </Link>
            .
          </span>
        </p>
      )}
    </div>,
    document.body,
  );
}
