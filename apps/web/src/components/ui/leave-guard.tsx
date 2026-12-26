"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useResetWhenHidden } from "@/lib/use-reset-when-hidden";

/**
 * Whether following a link takes this tab off the page it is on: not a new tab, a download, another site or an anchor.
 * Nor an enlarged card's page: a look-up that Back returns from, under a layer the dialog couldn't show over.
 */
function leavesPage(link: HTMLAnchorElement): boolean {
  if ((link.target !== "" && link.target !== "_self") || link.hasAttribute("download") || link.closest("[data-card-zoom]")) return false;
  const to = new URL(link.href, window.location.href);
  if (to.origin !== window.location.origin) return false;
  return to.hash === "" || to.pathname !== window.location.pathname || to.search !== window.location.search;
}

/** What takes the focus back after Stay: the link, or, for a link in a menu or drawer that shut, what opened it. */
function returnTo(link: HTMLAnchorElement): HTMLElement {
  const layer = link.closest('[role="menu"], [role="dialog"]');
  const opener = layer?.id ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(layer.id)}"]`) : null;
  return opener ?? link;
}

/**
 * Asks before a page with unsaved changes is left. An in-app link opens a dialog, and Leave then follows the link as it
 * would have gone; closing or reloading the tab gets the browser's own question, the only one it allows.
 *
 * Staying is the safe answer: Stay opens with the focus, Escape and the X mean Stay, and the focus goes back to the link.
 *
 * Back is left alone: the page is kept as it was, so nothing is lost by it, and holding Back would take history entries
 * of our own (`useCloseOnBack` keeps those for overlays).
 */
export function LeaveGuard({ when, title, description }: { when: boolean; title: string; description: ReactNode }) {
  const router = useRouter();
  const [held, setHeld] = useState<HTMLAnchorElement | null>(null);
  /** Set while Leave follows the link, so this doesn't stop it again. */
  const leaving = useRef(false);
  const stay = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useResetWhenHidden(() => setHeld(null));

  useEffect(() => {
    if (!when) return;
    // On the window, before React's own listeners: a link that navigates from its own handler is stopped too.
    const onClick = (e: MouseEvent) => {
      if (leaving.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || !leavesPage(link)) return;
      e.preventDefault();
      e.stopPropagation();
      // Found before the menu or drawer shuts, while the link is still in it.
      opener.current = returnTo(link);
      // A menu or drawer that held the link never heard the press: Escape shuts it, or it would stay open after Stay.
      if (link.closest('[role="menu"], [role="dialog"]'))
        link.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      setHeld(link);
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [when]);

  function leave() {
    const link = held;
    setHeld(null);
    if (!link) return;
    leaving.current = true;
    // A menu's link went with its menu, so its address is followed instead.
    if (link.isConnected) link.click();
    else router.push(`${link.pathname}${link.search}${link.hash}` as Route);
    leaving.current = false;
  }

  return (
    <Dialog open={held !== null} onOpenChange={(open) => !open && setHeld(null)}>
      <DialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          stay.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          // There is no trigger for the dialog to give focus back to, so it would drop to the page.
          e.preventDefault();
          if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TriangleAlert aria-hidden className="size-5 text-warning" />
            {title}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={leave}>
            Leave
          </Button>
          <DialogClose asChild>
            <Button type="button" ref={stay}>
              Stay
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
