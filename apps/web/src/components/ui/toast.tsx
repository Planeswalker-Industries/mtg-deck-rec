"use client";

import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "cn";
import { useIsClient } from "@/lib/use-is-client";

/**
 * Where a page's toasts show: a live region pinned to the foot of the window, portalled to <body>. It stays mounted
 * while its toast comes and goes, so a screen reader hears each one. `className` moves it up, clear of a docked bar
 * (`bottom-[…]`); nothing else.
 */
export function ToastRegion({ className, children }: { className?: string; children: ReactNode }) {
  const client = useIsClient();
  if (!client) return null;
  return createPortal(
    <div role="status" aria-live="polite" className={cn("pointer-events-none fixed inset-x-4 bottom-4 z-50 mx-auto max-w-sm", className)}>
      {children}
    </div>,
    document.body,
  );
}

/**
 * One toast: a line of raised paper held above the page, with the status icon its line needs (a check for done, a
 * spinner for working, the error icon for a failure) and an action at its end (Undo, Dismiss). An error gets the red
 * edge. Put it inside a `ToastRegion`, rendered only while it shows.
 */
export function Toast({
  icon,
  action,
  error = false,
  children,
}: {
  icon?: ReactNode;
  action?: ReactNode;
  error?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "pointer-events-auto flex min-h-11 items-center gap-2 rounded-lg border bg-sleeve px-3 py-2 text-sm shadow-lift",
        error ? "border-destructive" : "border-seam",
      )}
    >
      {icon}
      <span className="min-w-0 grow">{children}</span>
      {action}
    </div>
  );
}
