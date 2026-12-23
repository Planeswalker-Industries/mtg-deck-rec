"use client";

import { useId, useState } from "react";
import type { StatLine } from "@mtg/core/journey";
import { Check } from "lucide-react";
import { cn } from "cn";
import { Tip } from "@/components/ui/tip";
import { FOCUS_RING, PHONE_HIT_AREA, REGION_TITLE, TIP_TEXT } from "@/lib/constants";
import { CardStrip } from "./card-strip";
import { ColoursHelp } from "./colours-help";
import type { Finder } from "./find-button";
import { StatRows, type CardsFor } from "./fundamentals";
import { countingNote, LineIcon, lineName } from "./line-meta";
import { lineStatus, LineTally, rangeLabel } from "./range-bar";

/**
 * One column a colour, at least this wide: symbol, a two-figure count and the check. Five fit the side sheet from 1280 px
 * and a 360 px phone; a narrower sheet starts a second row.
 */
const COLOUR_COLUMNS = "grid grid-cols-[repeat(auto-fit,minmax(3.9rem,1fr))] gap-0.5";
/** Up to this many colours leave room between symbol, count and check; four and five need the width. */
const ROOMY_COLOURS = 3;

/**
 * The colours that meet their need, side by side in one row: symbol, count and a check, named in full for a screen
 * reader. Each opens its cards under the row, one colour at a time.
 */
function OnTarget({ lines, cardsFor }: { lines: readonly StatLine[]; cardsFor: CardsFor }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const panelId = useId();
  const open = lines.find((line) => line.key === openKey);
  const entries = open ? cardsFor(open) : [];
  return (
    // A container, so up to three colours grow their symbol and count only where the sheet has the room (not at 1024 px).
    <div className="@container flex flex-col gap-2">
      <ul aria-label="Mana sources on target" className={COLOUR_COLUMNS}>
        {lines.map((line) => {
          const name = `${lineName(line)}: ${line.value} sources, ${rangeLabel(line.target, true)}, on target`;
          const shown = line.key === open?.key;
          return (
            <li key={line.key} className="flex">
              <button
                type="button"
                aria-label={name}
                title={name}
                aria-expanded={shown}
                aria-controls={shown ? panelId : undefined}
                onClick={() => setOpenKey(shown ? null : line.key)}
                className={cn(
                  FOCUS_RING,
                  "flex min-h-11 w-full cursor-pointer items-center justify-center rounded-md",
                  lines.length <= ROOMY_COLOURS ? "gap-1.5 @xs:min-h-14 @xs:gap-2" : "gap-px",
                  shown ? "bg-primary/10 inset-ring inset-ring-primary/60" : "bg-foreground/5 hover:bg-foreground/10",
                )}
              >
                <LineIcon line={line} className={lines.length <= ROOMY_COLOURS ? "@xs:size-8" : undefined} />
                <span className={cn("font-mono text-xl", lines.length <= ROOMY_COLOURS && "@xs:text-2xl")}>{line.value}</span>
                <Check aria-hidden className="size-3 shrink-0 text-success" strokeWidth={3.5} />
              </button>
            </li>
          );
        })}
      </ul>
      {open && (
        <div id={panelId} role="group" aria-label={`${lineName(open)} sources`} className="flex flex-col gap-3 pb-2">
          <p className="text-sm text-muted-foreground">{countingNote(open)}</p>
          {entries.length > 0 && <CardStrip entries={entries} label={`${lineName(open)}: cards in your deck`} />}
          <p className="text-sm">
            <LineTally line={open} />
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * Each colour's sources against the least it needs. A minimum: more is never a problem. A colour that is short, then
 * one the player ignored, keeps a full row with its range bar; the ones on target share a row under them.
 */
export function ManaSources({
  lines,
  cardsFor,
  find,
  help,
}: {
  lines: readonly StatLine[];
  cardsFor: CardsFor;
  find: Finder | null;
  /** The estimate's (?) goes here when no hard-to-cast part below carries it. */
  help: boolean;
}) {
  const heading = useId();
  if (lines.length === 0) return null;
  const withStatus = (status: ReturnType<typeof lineStatus>) => lines.filter((line) => lineStatus(line) === status);
  const rows = [...withStatus("below"), ...withStatus("ignored")];
  const onTarget = withStatus("in");
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3 id={heading} className={`${REGION_TITLE} flex-1`}>
          <Tip
            content="Sources of each color, to cast your spells on time. An estimate."
            className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm")}
          >
            Mana sources
          </Tip>
        </h3>
        {help && <ColoursHelp />}
      </div>
      {rows.length > 0 && <StatRows label="Mana sources" lines={rows} cardsFor={cardsFor} find={find} />}
      {onTarget.length > 0 && <OnTarget lines={onTarget} cardsFor={cardsFor} />}
    </section>
  );
}
