"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { CardSummary, DeckSection, ResolvedLine } from "@mtg/core/contract";
import type { LineFixes } from "@mtg/core/parse";
import { cn } from "cn";
import { CardImage } from "@/components/cards/card-image";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { displayName } from "@/lib/cards";
import { FOCUS_RING, SECTION_TITLE } from "@/lib/constants";

/** Guesses offered for one line: past the closest three, a guess is seldom the card. */
const MAX_SUGGESTIONS = 3;
/** Rows drawn at once. A wrong file can hold hundreds of bad lines; the next ones move up as these are settled. */
const MAX_ROWS = 40;

const lineCount = (n: number) => `${n} line${n === 1 ? "" : "s"}`;

/** Where a line's card goes, said only when it isn't the main deck: skipping a commander is not skipping a card. */
const SECTION_LABELS: Record<DeckSection, string | null> = {
  commander: "Commander",
  companion: "Companion",
  main: null,
  sideboard: "Sideboard",
  maybeboard: "Maybeboard",
};

/** The closest cards, each once: a two-faced card can match by its whole name and by a face's. */
function guessesFor({ resolution }: ResolvedLine): CardSummary[] {
  const cards = resolution.status === "unresolved" ? resolution.suggestions : resolution.status === "ambiguous" ? resolution.options : [];
  return cards.filter((card, i) => cards.findIndex(({ id }) => id === card.id) === i).slice(0, MAX_SUGGESTIONS);
}

/**
 * The lines of a decklist that matched no card: each with its closest cards to tap and Skip, and Skip all for the rest.
 * Once every line is settled it hands over the choices, which `applyLineFixes` turns into the new decklist. It holds
 * the choices itself, so give it a `key` that changes with each reading of a list.
 */
export function LineFixList({
  lines,
  onSettled,
  outdated = false,
  outdatedNote = "You edited the decklist. Analyze it again.",
}: {
  /** The lines that matched no card. */
  lines: readonly ResolvedLine[];
  /** Every line is fixed or skipped. False when the list couldn't be read again: the last choice is taken back. */
  onSettled: (fixes: LineFixes) => Promise<boolean>;
  /** The list these lines came from was edited since, so a choice here would undo the edit. */
  outdated?: boolean;
  /** What to do then, in the words of the button that reads the list. */
  outdatedNote?: string;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [fixes, setFixes] = useState<LineFixes>(new Map());
  const [announcement, setAnnouncement] = useState("");
  const left = lines.filter(({ line }) => !fixes.has(line.lineNo));
  const shown = left.slice(0, MAX_ROWS);

  // The list opens under the decklist box, off a phone's screen: go to it, and let a screen reader read its heading.
  useEffect(() => {
    heading.current?.closest("section")?.scrollIntoView({ block: "start", behavior: "smooth" });
    heading.current?.focus({ preventScroll: true });
  }, []);

  /** Records the choices. Focus goes to the row that takes the settled one's place, or to the heading after the last. */
  async function settle(settled: readonly ResolvedLine[], name: string | null, said: string) {
    const next = new Map(fixes);
    for (const { line } of settled) next.set(line.lineNo, name);
    const remaining = left.length - settled.length;
    const at = settled[0] ? left.indexOf(settled[0]) : 0;
    const rows = list.current?.children;
    const neighbour = remaining > 0 ? (rows?.[at + 1] ?? rows?.[at - 1]) : heading.current;
    if (neighbour instanceof HTMLElement) neighbour.focus({ preventScroll: remaining === 0 });
    setFixes(next);
    setAnnouncement(remaining > 0 ? `${said} ${lineCount(remaining)} left.` : said);
    if (remaining > 0 || (await onSettled(next))) return;
    setFixes(fixes);
    setAnnouncement("");
  }

  return (
    <Sheet aria-labelledby={headingId} className="flex flex-col gap-4">
      {/* Stuck while the rows scroll, so Skip all stays in reach however long the list is. */}
      <div className="paper-ground sticky top-0 z-10 -mx-4 -mt-4 flex flex-wrap items-center justify-between gap-2 border-b border-seam px-4 py-3 sm:-mx-6 sm:-mt-6 sm:px-6">
        <h2 id={headingId} ref={heading} tabIndex={-1} className={cn(SECTION_TITLE, "outline-none")}>
          {left.length > 0 ? `${lineCount(left.length)} didn't match a card` : "Reading your deck…"}
        </h2>
        {left.length > 1 && (
          <Button
            type="button"
            size="lg"
            variant="outline"
            disabled={outdated}
            onClick={() => void settle(left, null, `${lineCount(left.length)} skipped.`)}
          >
            Skip all
          </Button>
        )}
      </div>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {left.length > 0 && (
        <p className="text-sm text-muted-foreground">{outdated ? outdatedNote : "Tap the right card, or skip the line."}</p>
      )}
      <ul ref={list} className="flex flex-col divide-y divide-seam">
        {shown.map((resolved) => {
          const { line } = resolved;
          const pasted = line.raw.trim();
          const guesses = guessesFor(resolved);
          const section = SECTION_LABELS[line.section];
          return (
            <li key={line.lineNo} tabIndex={-1} className={cn(FOCUS_RING, "flex flex-col gap-2 py-3 first:pt-0 last:pb-0")}>
              <p className="flex flex-wrap items-baseline gap-x-2">
                {/* A line of a wrong file can be a paragraph. */}
                <span className="line-clamp-2 min-w-0 font-semibold wrap-anywhere">{pasted}</span>
                {section && <span className="text-sm text-muted-foreground">{section}</span>}
                {guesses.length === 0 && <span className="text-sm text-muted-foreground">No close match</span>}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {guesses.map((card) => (
                  <Button
                    key={card.id}
                    type="button"
                    size="lg"
                    variant="outline"
                    disabled={outdated}
                    aria-label={`${displayName(card)} for ${pasted}`}
                    className="h-auto min-w-0 shrink py-1 pl-1 text-left whitespace-normal"
                    onClick={() => void settle([resolved], card.name, `${displayName(card)} for ${pasted}.`)}
                  >
                    <span className="w-8 shrink-0">
                      <CardImage card={card} variant="small" alt="" sizes="32px" />
                    </span>
                    {displayName(card)}
                  </Button>
                ))}
                <Button
                  type="button"
                  size="lg"
                  variant="ghost"
                  disabled={outdated}
                  aria-label={`Skip ${pasted}`}
                  onClick={() => void settle([resolved], null, `${pasted} skipped.`)}
                >
                  Skip
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {left.length > shown.length && (
        <p className="border-t border-seam pt-4 text-sm text-muted-foreground">{lineCount(left.length - shown.length)} more after these.</p>
      )}
    </Sheet>
  );
}
