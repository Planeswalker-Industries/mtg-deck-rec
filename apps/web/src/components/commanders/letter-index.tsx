import type { Route } from "next";
import Link from "next/link";
import { cn } from "cn";
import { FOCUS_RING, PILL_OFF, PILL_ON } from "@/lib/constants";
import { INDEX_LETTERS, type IndexLetter } from "@/lib/commander-letters";

/** A letter's label: the letter itself, or "#" for commanders whose names start with a digit or a symbol. */
export const indexLetterLabel = (letter: IndexLetter) => (letter === "other" ? "#" : letter.toUpperCase());

export const commandersLetterHref = (letter: IndexLetter) => `/commanders/${letter}` as Route;

/**
 * The A–Z index of commander pages, each letter a plain link with its count, so every commander page is a link or two
 * from /commanders. A letter with no commanders shows, unlinked, to keep the row's shape; "#" shows only when it has some.
 */
export function LetterIndex({ counts, current }: { counts: Record<IndexLetter, number>; current?: IndexLetter }) {
  const letters = INDEX_LETTERS.filter((letter) => letter !== "other" || counts.other > 0);
  return (
    <nav aria-label="Commanders A to Z">
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(3rem,1fr))] gap-2">
        {letters.map((letter) => {
          const count = counts[letter];
          const label = indexLetterLabel(letter);
          const cell = "flex min-h-11 flex-col items-center justify-center rounded-lg border px-1 py-1 leading-tight";
          return (
            <li key={letter}>
              {count > 0 ? (
                <Link
                  href={commandersLetterHref(letter)}
                  aria-current={letter === current ? "page" : undefined}
                  aria-label={`${label}, ${count.toLocaleString("en-US")} commanders`}
                  className={cn(cell, letter === current ? PILL_ON : PILL_OFF, FOCUS_RING)}
                >
                  <span className="font-semibold">{label}</span>
                  <span className="font-mono text-xs text-muted-foreground">{count.toLocaleString("en-US")}</span>
                </Link>
              ) : (
                <span aria-label={`${label}, no commanders`} className={cn(cell, "border-seam text-muted-foreground")}>
                  <span className="font-semibold">{label}</span>
                  <span className="font-mono text-xs">0</span>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
