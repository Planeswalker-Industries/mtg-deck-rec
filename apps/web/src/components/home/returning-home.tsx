"use client";

import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { listMyDecksAction } from "@/app/decks/actions";
import { callAction } from "@/lib/api/call-action";
import { reportClientError } from "@/lib/client-error-report";
import { HOME_GIVE_UP_MS, hasSessionCookie, markReturning, RETURNING_KEYS, writeHomeDeckCount } from "@/lib/home-returning";
import { ReturningSkeleton } from "./returning-skeleton";

/** A view that never arrived says there is nothing to show: the public page, not an error screen. */
function NoView({ onNothing }: { onNothing: () => void }) {
  useLayoutEffect(() => {
    onNothing();
    // Once: `onNothing` is new every render of the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

/** Only a returning visitor downloads it: the public page carries none of its code. */
const ReturningView = lazy(() =>
  import("./returning-view").catch((error: unknown) => {
    reportClientError("home.returningView", error);
    return { default: NoView };
  }),
);

/** The places held while the view loads, given up for the public page if it takes too long. */
function Waiting({ onGiveUp }: { onGiveUp: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onGiveUp, HOME_GIVE_UP_MS);
    return () => window.clearTimeout(timer);
    // Counted from when the wait began.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <ReturningSkeleton />;
}

const RETURNING_SCRIPT = `(${markReturning.toString()})(document.currentScript.parentElement,${JSON.stringify(RETURNING_KEYS)})`;

/**
 * Home for two kinds of visitor. `children` is the public page, the same prerendered HTML for everyone; a returning
 * visitor (an unsaved deck in this browser, or saved decks in their account) gets "Pick up where you left off" in its
 * place. Which it is is decided as the browser parses the page, by the inline script, so nothing is painted and then
 * replaced; a visit that arrives by a link decides the same way before its first paint.
 */
export function ReturningHome({ children, startAnother }: { children: ReactNode; startAnother: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  /** Null until this browser has been asked, as on the server: both are rendered, and CSS shows one. */
  const [back, setBack] = useState<boolean | null>(null);
  /** The places the skeleton held for saved decks, which the view holds in turn until they load. */
  const [rows, setRows] = useState(0);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    // The scripts are here: the page's own give-up timer leaves the view to this component.
    el.dataset.hydrated = "1";
    markReturning(el, RETURNING_KEYS);
    const returning = el.dataset.view === "back";
    setBack(returning);
    setRows(Number(el.dataset.rows ?? 0));
    // A player whose account had no decks may have saved one elsewhere: asked quietly, for their next visit, so the
    // page in front of them never changes under their thumb.
    if (returning || !hasSessionCookie()) return;
    void callAction(() => listMyDecksAction()).then((r) => {
      if (r.ok) writeHomeDeckCount(r.data.length);
    });
  }, []);

  /** The browser turned out to hold nothing to show after all: the public page. */
  function showPublic() {
    delete root.current?.dataset.view;
    setBack(false);
  }

  return (
    // The script marks this element before React hydrates it.
    <div ref={root} suppressHydrationWarning className="group/home">
      {/* Runs on a page load only: React never runs a script it renders in the browser, where the effect above decides. */}
      <script
        type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: RETURNING_SCRIPT }}
      />
      {back !== true && <div className="group-data-[view=back]/home:hidden">{children}</div>}
      {back !== false && (
        <div className="hidden group-data-[view=back]/home:block">
          {back ? (
            <Suspense fallback={<Waiting onGiveUp={showPublic} />}>
              <ReturningView rows={rows} startAnother={startAnother} onNothing={showPublic} />
            </Suspense>
          ) : (
            <ReturningSkeleton />
          )}
        </div>
      )}
    </div>
  );
}
