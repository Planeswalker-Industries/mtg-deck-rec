"use client";

import type { ReactNode } from "react";
import { cn } from "cn";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { HINT_TEXT } from "@/lib/constants";

/**
 * A control's label that opens what the control means (`HINT_TEXT`: ink with an espresso dotted underline), in a
 * dialog, on a tap or a click, never on hover alone. `children` is the label as seen, plus any icon or screen-reader
 * words after it. A value with a short tip (a price's date) is a `Tip` instead.
 */
export function HintLabel({
  title,
  explanation,
  children,
  describes,
  className,
}: {
  /** The dialog's heading. */
  title: string;
  /** The dialog's text. */
  explanation: ReactNode;
  children: ReactNode;
  /** The id of the control it labels, which the trigger describes. */
  describes?: string;
  className?: string;
}) {
  return (
    <Dialog>
      <DialogTrigger
        aria-describedby={describes}
        className={cn("inline-flex min-h-11 w-fit cursor-pointer items-center gap-1 text-sm font-semibold", HINT_TEXT, className)}
      >
        {children}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{explanation}</DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>
  );
}
