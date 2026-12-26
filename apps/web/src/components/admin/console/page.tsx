"use client";

import type { ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { cn } from "cn";
import { CONSOLE_TITLE, FOCUS_RING } from "@/lib/constants";
import { areaOf } from "./areas";

/**
 * A console screen: its title on the walnut with the controls that shape the whole screen beside it, then its boards
 * and sheets. Below `lg`, where the rail isn't shown, the area's other screens are tabs under the title.
 */
export function ConsolePage({
  title,
  beside,
  tools,
  record = false,
  children,
}: {
  title: string;
  beside?: ReactNode;
  tools?: ReactNode;
  /** A record is open in place of the list below `lg`: what shapes the list steps aside for it. */
  record?: boolean;
  children: ReactNode;
}) {
  const area = areaOf(useLocation().pathname);

  return (
    <div className="flex min-w-0 flex-col gap-3 sm:gap-4">
      <div className={cn("flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2 max-sm:px-4", record && "max-lg:sr-only")}>
        <h1 className={CONSOLE_TITLE}>{title}</h1>
        {beside}
        {tools && <div className="flex min-w-0 flex-wrap items-center gap-2 justify-end max-sm:grow sm:flex-1">{tools}</div>}
      </div>
      {area && area.screens.length > 1 && (
        <nav
          aria-label={`${area.label} screens`}
          className={cn("board flex overflow-x-auto max-sm:border-x-0 lg:hidden", record && "hidden")}
        >
          {area.screens.map((screen) => (
            <NavLink
              key={screen.to}
              to={screen.to}
              className={({ isActive }) =>
                cn(
                  FOCUS_RING,
                  "relative flex min-h-11 shrink-0 items-center px-4 text-sm text-primary focus-visible:-outline-offset-2",
                  isActive && "font-semibold text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-1 after:bg-primary",
                )
              }
            >
              {screen.label}
            </NavLink>
          ))}
        </nav>
      )}
      {children}
    </div>
  );
}
