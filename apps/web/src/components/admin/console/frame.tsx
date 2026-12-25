"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { Menu, Search } from "lucide-react";
import { cn } from "cn";
import { FOCUS_RING } from "@/lib/constants";
import { useOpenCounts } from "../open-counts";
import { AREAS, areaOf, type Area, type AreaCount } from "./areas";
import { Jump } from "./jump";

/** Four beside More: a fifth would leave each under the 44 px a thumb needs on the narrowest phones. */
const DOCK_PLACES = 4;
/** The areas with a place of their own in the phone's bar; the rest are behind More. */
const DOCKED = AREAS.slice(0, DOCK_PLACES);

type Counts = Partial<Record<AreaCount, number>>;
/** What waits in an inbox. Tickets are the project's plan, not something waiting on anybody, so they don't add up here. */
const waiting = (area: Area, counts: Counts) =>
  area.screens.reduce((sum, s) => sum + (s.count && s.count !== "tickets" ? (counts[s.count] ?? 0) : 0), 0);

/**
 * The console around every admin screen, under the site header: a rail of six areas from `lg` (the open area shows its
 * screens), and below that a bar at the foot of the window. The rail stays in view as the page scrolls.
 */
export function Frame({ children }: { children: ReactNode }) {
  const [jumping, setJumping] = useState(false);
  const counts = useOpenCounts();
  const { pathname } = useLocation();
  const section = pathname.split("/")[1];

  // Another screen starts at its top; opening a record on the same one keeps the list where it is.
  useEffect(() => {
    // Braces matter: `scrollTo` answers a promise in newer browsers, and an effect may only return its cleanup.
    window.scrollTo(0, 0);
  }, [section]);
  useEffect(() => {
    const open = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      // Never over a question that is waiting for its answer: only the palette itself is closed by its own keys.
      setJumping((was) => (was ? false : document.querySelector("[role=dialog]") === null));
    };
    window.addEventListener("keydown", open);
    return () => window.removeEventListener("keydown", open);
  }, []);

  return (
    <div className="wood console min-h-[80vh] bg-none! lg:grid lg:grid-cols-[14rem_minmax(0,1fr)]">
      <a
        href="#console"
        className="sr-only focus:not-sr-only focus:absolute focus:z-20 focus:m-2 focus:rounded-lg focus:bg-sleeve focus:px-3 focus:py-2 focus:text-primary"
      >
        Skip to the screen
      </a>
      <Rail counts={counts} onJump={() => setJumping(true)} />
      <div
        id="console"
        tabIndex={-1}
        className="mx-auto w-full max-w-[110rem] min-w-0 py-4 outline-none max-lg:pb-24 sm:px-4 lg:px-6 lg:py-5"
      >
        {children}
      </div>
      <Dock counts={counts} onMore={() => setJumping(true)} />
      <Jump open={jumping} onClose={() => setJumping(false)} />
    </div>
  );
}

function Rail({ counts, onJump }: { counts: Counts; onJump: () => void }) {
  const current = areaOf(useLocation().pathname);
  return (
    <div className="border-r border-(--wood-bar-rule) bg-(--wood-bar)/80 max-lg:hidden">
      <nav aria-label="Admin" className="sticky top-0 flex max-h-dvh flex-col gap-0.5 overflow-y-auto p-3">
        <button
          type="button"
          onClick={onJump}
          className={cn(
            FOCUS_RING,
            "mb-3 flex h-9 items-center gap-2 rounded-lg border border-input px-3 text-sm text-muted-foreground transition-colors hover:border-primary",
          )}
        >
          <Search aria-hidden className="size-4" />
          Jump to
          <kbd className="ml-auto font-mono text-xs">Ctrl K</kbd>
        </button>
        {AREAS.map((area) => {
          const Icon = area.icon;
          const here = area === current;
          const alone = area.screens.length === 1;
          const count = waiting(area, counts);
          return (
            <div key={area.label}>
              <Link
                to={area.screens[0]!.to}
                aria-current={here && alone ? "page" : undefined}
                className={cn(
                  FOCUS_RING,
                  "flex h-10 items-center gap-2.5 rounded-lg px-3 font-semibold text-primary transition-colors hover:text-(--wood-accent-ink)",
                  here && "text-foreground",
                  here && alone && "lit bg-(--espresso) hover:text-foreground",
                )}
              >
                <Icon aria-hidden className="size-4.5 shrink-0" />
                {area.label}
                {!here && count > 0 && <Count n={count} />}
              </Link>
              {here && !alone && (
                <div className="mb-2 ml-5 flex flex-col border-l border-(--wood-bar-rule)">
                  {area.screens.map((screen) => (
                    <NavLink
                      key={screen.to}
                      to={screen.to}
                      className={({ isActive }) =>
                        cn(
                          FOCUS_RING,
                          "relative flex h-8 items-center pr-3 pl-4.5 text-sm text-primary transition-colors hover:text-(--wood-accent-ink)",
                          isActive &&
                            "font-semibold text-foreground before:absolute before:inset-y-1.5 before:-left-0.5 before:w-0.75 before:bg-primary",
                        )
                      }
                    >
                      {screen.label}
                      {screen.count && (counts[screen.count] ?? 0) > 0 && <Count n={counts[screen.count]!} />}
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
    </div>
  );
}

const Count = ({ n }: { n: number }) => (
  <span className="ml-auto font-mono text-sm font-normal text-foreground">
    {n.toLocaleString()}
    <span className="sr-only"> open</span>
  </span>
);

const DOCK_ITEM = "relative flex min-h-16 flex-col items-center justify-center gap-1 text-xs text-primary focus-visible:-outline-offset-4";

function Dock({ counts, onMore }: { counts: Counts; onMore: () => void }) {
  const current = areaOf(useLocation().pathname);
  const elsewhere = current !== undefined && !DOCKED.includes(current);
  return (
    <nav
      aria-label="Admin"
      className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-(--wood-bar-rule) bg-(--wood-bar) pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      {DOCKED.map((area) => {
        const Icon = area.icon;
        const here = area === current;
        const count = waiting(area, counts);
        return (
          <Link
            key={area.label}
            to={area.screens[0]!.to}
            aria-current={here ? "true" : undefined}
            className={cn(FOCUS_RING, DOCK_ITEM, here && DOCK_HERE)}
          >
            <span className="relative">
              <Icon aria-hidden className="size-5" />
              {count > 0 && (
                <span className="absolute -top-1.5 left-3.5 rounded-full bg-(--espresso) px-1.5 font-mono text-xs text-foreground">
                  {count.toLocaleString()}
                  <span className="sr-only"> open</span>
                </span>
              )}
            </span>
            {area.label}
          </Link>
        );
      })}
      <button type="button" onClick={onMore} className={cn(FOCUS_RING, DOCK_ITEM, elsewhere && DOCK_HERE)}>
        <Menu aria-hidden className="size-5" />
        More
      </button>
    </nav>
  );
}

const DOCK_HERE = "font-semibold text-foreground shadow-[inset_0_3px_0_var(--primary)]";
