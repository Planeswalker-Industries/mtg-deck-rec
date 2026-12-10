"use client";

import type { ComponentType } from "react";
import { cn } from "cn";
import { FOCUS_RING, TOGGLE_OFF, TOGGLE_ON } from "@/lib/constants";

export type SegmentOption<T extends string | number | boolean> = {
  value: T;
  label: string;
  /** A lucide icon before the label. */
  icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
};

/**
 * One of a few options, side by side on a recessed track (Swipe or List, Images or List, Deck or Edit). Every option is
 * espresso text, because it can be pressed; the chosen one keeps that look with the thick espresso edge (`TOGGLE_ON`),
 * never a fill. 44 px tall on phones.
 */
export function SegmentedControl<T extends string | number | boolean>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  /** The group's accessible name. */
  label: string;
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("inline-flex w-fit shrink-0 rounded-lg bg-muted p-0.5", className)}>
      {options.map(({ value: v, label: text, icon: Icon }) => (
        <button
          key={String(v)}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={cn(
            "inline-flex items-center justify-center gap-1 rounded-md px-4 py-1 text-sm transition-colors max-sm:min-h-11",
            FOCUS_RING,
            value === v ? TOGGLE_ON : TOGGLE_OFF,
          )}
        >
          {Icon && <Icon aria-hidden className="size-3.5" />}
          {text}
        </button>
      ))}
    </div>
  );
}
