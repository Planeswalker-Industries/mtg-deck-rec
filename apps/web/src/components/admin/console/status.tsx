"use client";

import type { ReactNode } from "react";
import { Activity, CircleAlert, CircleCheck, CircleMinus, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";

/** What a thing's state asks of an admin: nothing, a look, a hand, or simply that it is off or at work. */
export type Tone = "ok" | "warn" | "bad" | "off" | "live";

const LOOK: Record<Tone, { Icon: LucideIcon; className: string; label: string }> = {
  ok: { Icon: CircleCheck, className: "text-success", label: "Fine" },
  warn: { Icon: TriangleAlert, className: "text-warning", label: "Warning" },
  bad: { Icon: CircleAlert, className: "text-destructive", label: "Problem" },
  off: { Icon: CircleMinus, className: "text-muted-foreground", label: "Off" },
  live: { Icon: Activity, className: "text-foreground", label: "Running" },
};

/** A state as its icon alone, named for screen readers, beside words that say the rest. */
export function StatusIcon({ tone, className }: { tone: Tone; className?: string }) {
  const { Icon, className: color, label } = LOOK[tone];
  return <Icon role="img" aria-label={label} className={cn("size-5 shrink-0", color, className)} />;
}

/**
 * A state in words with its icon. Only trouble is coloured in full: in a column of runs that went fine, `quiet` leaves
 * the good ones in soft ink so the one that failed is what the eye finds.
 */
export function Status({ tone, quiet = false, icon, children }: { tone: Tone; quiet?: boolean; icon?: LucideIcon; children: ReactNode }) {
  const look = LOOK[tone];
  const Icon = icon ?? look.Icon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 align-middle text-sm whitespace-nowrap",
        quiet ? "text-muted-foreground" : cn("font-semibold", look.className),
      )}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      {children}
    </span>
  );
}
