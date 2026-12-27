"use client";

import { useState } from "react";
import { CircleHelp } from "lucide-react";
import type { IgnoredTerm } from "@mtg/core/search";
import { cn } from "cn";
import { Alert } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FOCUS_RING, PHONE_HIT_AREA } from "@/lib/constants";

export interface SearchExample {
  code: string;
  label: string;
}

/** Searches a player can tap to run: what the header offers on an empty box. */
export const SEARCH_STARTERS: readonly SearchExample[] = [
  { label: "Gruul dragons", code: "t:dragon id:gruul" },
  { label: "Low-cost card draw", code: 'o:"draw a card" mv<=2' },
  { label: "Simic commanders", code: "is:commander id:simic" },
];

/** One working example of each code a player is likely to want, by what they want it for. */
const SEARCH_CODES: readonly SearchExample[] = [
  { label: "Fits these colors", code: "id:gruul" },
  { label: "Type", code: "t:dragon" },
  { label: "Rules text", code: 'o:"draw a card"' },
  { label: "Mana value", code: "mv<=2" },
  { label: "Price", code: "usd<5" },
  { label: "What it does", code: "otag:removal" },
  { label: "Keyword", code: "kw:flying" },
  { label: "Power", code: "pow>=7" },
  { label: "Set and rarity", code: "s:ltr r:mythic" },
  { label: "Commanders", code: "is:commander id:simic" },
  { label: "Leave out", code: "t:elf -o:draw" },
  { label: "Either", code: "t:elf (o:draw or o:token)" },
];

/** One example as a row of the header's list: its name, then what to type. */
export function SearchExampleText({ label, code }: SearchExample) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="text-sm font-semibold">{label}</span>
      <span className="truncate font-mono text-sm text-primary">{code}</span>
    </span>
  );
}

/** Every code as a ruled list of buttons, what it is for on the left and what to type on the right. `page`: in columns, on a page of its own. */
export function SearchExamples({ page = false, onPick }: { page?: boolean; onPick: (code: string) => void }) {
  return (
    <ul className={page ? "gap-x-10 border-t border-seam md:columns-2 xl:columns-3" : "border-t border-seam"}>
      {SEARCH_CODES.map(({ label, code }) => (
        <li key={code} className={cn("break-inside-avoid border-b border-seam", page ? "max-md:last:border-b-0" : "last:border-b-0")}>
          <button
            type="button"
            onClick={() => onPick(code)}
            className={cn(
              "flex min-h-11 w-full flex-wrap items-center justify-between gap-x-4 text-left text-sm hover:bg-primary/10",
              FOCUS_RING,
            )}
          >
            <span className="font-semibold">{label}</span>
            <span className="font-mono text-primary">{code}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What a search left out and why, and what its values didn't find. Nothing when there is nothing to say. */
export function SearchNotes({ ignored, notes = [] }: { ignored: readonly IgnoredTerm[]; notes?: readonly string[] }) {
  if (ignored.length === 0 && notes.length === 0) return null;
  return (
    <Alert variant="warning">
      <ul className="flex flex-col gap-1">
        {ignored.map((term, i) => (
          <li key={i}>
            <span className="font-mono break-all">{term.text}</span>: {term.reason}
          </li>
        ))}
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </Alert>
  );
}

/** The (?) inside a search box, opening the codes; `className` places it. */
export function SearchCodesButton({ onPick, className }: { onPick: (code: string) => void; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label="Search codes"
        // The box keeps its focus, and its list stays up, while the press is made.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen(true)}
        className={cn(
          PHONE_HIT_AREA,
          FOCUS_RING,
          "inline-flex size-7 items-center justify-center rounded-md text-primary hover:bg-primary/10",
          className,
        )}
      >
        <CircleHelp aria-hidden className="size-4" />
      </button>
      <SearchCodesDialog open={open} onOpenChange={setOpen} onPick={onPick} />
    </>
  );
}

/** Every search code by example; tapping one runs it. */
export function SearchCodesDialog({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (code: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Search codes</DialogTitle>
        </DialogHeader>
        <SearchExamples
          onPick={(code) => {
            onOpenChange(false);
            onPick(code);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
