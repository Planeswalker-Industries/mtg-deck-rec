"use client";

import type { ComponentType } from "react";
import { cn } from "cn";

export type SegmentOption<T extends string | number | boolean> = {
  value: T;
  label: string;
  /** A lucide icon before the label. */
  icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
};

/**
 * One of a few options, side by side as tabs, styled as the home page's How it works tabber (owner, 2026-12-10: every
 * toggle between options looks like the first one a visitor sees): a row ruled along its foot, the options divided.
 * Every option is espresso text, because it can be pressed; the chosen one sits on a lighter patch of paper with a thick
 * espresso bar along its foot, never a fill. 44 px tall. `fill` spreads it across its line in equal parts, for a
 * choice that is a form's own question (Build from, Spending).
 */
export function SegmentedControl<T extends string | number | boolean>({
  label,
  options,
  value,
  onChange,
  className,
  fill = false,
}: {
  /** The group's accessible name. */
  label: string;
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  fill?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "inline-flex w-fit shrink-0 divide-x divide-foreground/30 border-b border-foreground/25",
        fill && "w-full",
        className,
      )}
    >
      {options.map(({ value: v, label: text, icon: Icon }) => {
        const on = value === v;
        return (
          <button
            key={String(v)}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(v)}
            className={cn(
              "relative inline-flex min-h-11 items-center justify-center gap-1.5 px-4 text-sm text-primary transition-colors",
              "focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-primary",
              fill && "flex-1 basis-0",
              on
                ? "bg-sleeve/70 font-semibold after:absolute after:inset-x-0 after:-bottom-px after:h-1 after:bg-primary"
                : "hover:bg-primary/10",
            )}
          >
            {Icon && <Icon aria-hidden className="size-4" />}
            {text}
          </button>
        );
      })}
    </div>
  );
}
