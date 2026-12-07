"use client";

import { useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { CircleAlert, CircleCheck, LoaderCircle, Trash2, X } from "lucide-react";
import { cn } from "cn";
import { REMOVE_UNDO_MS, type EditNotice } from "./use-collection-editor";

/** How long "Saved" stays once every write has landed: long enough to read one word. */
const SAVED_TOAST_MS = 2000;

/** Nothing to subscribe to: `useSyncExternalStore` only tells the server render from the client one here. */
const subscribeNothing = () => () => {};

/**
 * The collection editor's toast: Saving…, Saved, a card just taken out with Undo, or a failed write. Pinned to the
 * bottom of the screen, so it shows wherever in the grid the edit was made; on phones it sits above the floating
 * search button. Portalled to <body>; the live region stays mounted so a screen reader hears each change.
 */
export function CollectionToast({ notice, onDismiss }: { notice: EditNotice | null; onDismiss: () => void }) {
  const mounted = useSyncExternalStore(
    subscribeNothing,
    () => true,
    () => false,
  );

  // Saved and Removed go by themselves; an error stays until dismissed, so it can't be missed.
  useEffect(() => {
    if (notice?.kind !== "saved" && notice?.kind !== "removed" && notice?.kind !== "info") return;
    const timer = window.setTimeout(onDismiss, notice.kind === "removed" ? REMOVE_UNDO_MS : SAVED_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [notice, onDismiss]);

  if (!mounted) return null;
  return createPortal(
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-20 z-50 mx-auto max-w-sm sm:bottom-4">
      {notice && (
        <div
          className={cn(
            "pointer-events-auto flex min-h-11 items-center gap-2 rounded-lg border bg-sleeve px-3 py-1.5 text-sm shadow-lift",
            notice.kind === "error" ? "border-destructive" : "border-seam",
          )}
        >
          {notice.kind === "saving" && (
            <>
              <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
              <span className="grow">Saving…</span>
            </>
          )}
          {notice.kind === "saved" && (
            <>
              <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
              <span className="grow">Saved</span>
            </>
          )}
          {notice.kind === "info" && (
            <>
              <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
              <span className="grow">{notice.message}</span>
            </>
          )}
          {notice.kind === "removed" && (
            <>
              <Trash2 aria-hidden className="size-4 shrink-0 text-cut" />
              <span className="min-w-0 grow truncate">Removed {notice.name}</span>
              <button
                type="button"
                onClick={notice.undo}
                className="-my-1 min-h-11 shrink-0 rounded-md px-2 font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-primary"
              >
                Undo
              </button>
            </>
          )}
          {notice.kind === "error" && (
            <>
              <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
              <span className="grow">{notice.message}</span>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={onDismiss}
                className="-my-1 flex size-11 shrink-0 items-center justify-center rounded-md text-primary focus-visible:outline-2 focus-visible:outline-primary"
              >
                <X aria-hidden className="size-4" />
              </button>
            </>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
