"use client";

import { useId, useState, type ReactNode } from "react";
import { COVERAGE, type CoverageCounts, type DeckStatsReport, type StatLine } from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";
import { ChevronDown } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { FOCUS_RING, SUBSECTION_TITLE } from "@/lib/constants";
import { CardStrip } from "./card-strip";
import { findLabel, LANDS_LINE, LineIcon, lineDefinition, lineName, REMOVAL_ROLE_ID } from "./line-meta";
import { lineStatus, RangeBar, rangeLabel, StatusNote } from "./range-bar";

/** A chance of 1, shown as a percentage. */
const PERCENT = 100;

/** The deck's cards counted in a line, for its row's detail. */
export type CardsFor = (line: StatLine) => readonly DeckEntry[];

/**
 * One line as a row: icon, name, count and range bar, opened by a press to what it counts, its cards and, when it is
 * off, Find. The row lays out by its container's width, so it reads the same in a wide sheet and a narrow one.
 */
export function StatRow({
  line,
  entries,
  onFind,
  extra,
}: {
  line: StatLine;
  entries: readonly DeckEntry[];
  onFind: ((key: string) => void) | null;
  /** More for the detail: the Lands row's odds, Removal's two kinds. */
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const minimum = line.group === "colours";
  const status = lineStatus(line);
  const off = status === "below" || status === "above";
  const name = lineName(line);
  return (
    <li className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          FOCUS_RING,
          "grid min-h-11 w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 rounded-md py-2 text-left @xl:grid-cols-[auto_11rem_3rem_minmax(0,1fr)_auto]",
        )}
      >
        <span className="col-start-1 row-start-1 flex">
          <LineIcon line={line} />
        </span>
        <span className="col-start-2 row-start-1 flex min-w-0 flex-col">
          <span className="font-semibold">{name}</span>
          <StatusNote status={status} minimum={minimum} />
        </span>
        <span className="col-start-3 row-start-1 text-right font-mono text-xl">{line.value}</span>
        <span className="col-span-3 col-start-2 row-start-2 block @xl:col-span-1 @xl:col-start-4 @xl:row-start-1">
          <RangeBar value={line.value} target={line.target} status={status} minimum={minimum} />
        </span>
        <ChevronDown
          aria-hidden
          className={cn(
            "col-start-4 row-start-1 size-4 shrink-0 text-primary transition-transform motion-reduce:transition-none @xl:col-start-5",
            !open && "-rotate-90",
          )}
        />
      </button>
      {open && (
        <div id={panelId} className="flex flex-col gap-3 pt-1 pb-4">
          <p className="text-sm text-muted-foreground">{lineDefinition(line)}</p>
          {extra}
          {entries.length > 0 ? (
            <CardStrip entries={entries} label={`${name}: cards in your deck`} />
          ) : (
            line.value === 0 && <p className="text-sm">None in your deck yet.</p>
          )}
          <p className="text-sm">
            <span className="font-mono">{line.value}</span> {minimum ? "sources" : "in your deck"} · {rangeLabel(line.target, minimum)}
          </p>
          {off && onFind && (
            <Button type="button" variant="outline" size="lg" className="self-start" onClick={() => onFind(line.key)}>
              {findLabel(line.label, status === "above")}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** A ruled list of rows; the container the rows lay themselves out by. */
export function StatRows({
  label,
  lines,
  cardsFor,
  onFind,
  extraFor,
}: {
  label: string;
  lines: readonly StatLine[];
  cardsFor: CardsFor;
  onFind: ((key: string) => void) | null;
  extraFor?: (line: StatLine) => ReactNode;
}) {
  return (
    <div className="@container">
      <ul aria-label={label} className="flex flex-col divide-y divide-seam">
        {lines.map((line) => (
          <StatRow key={line.key} line={line} entries={cardsFor(line)} onFind={onFind} extra={extraFor?.(line)} />
        ))}
      </ul>
    </div>
  );
}

const pct = (chance: number) => `${Math.round(chance * PERCENT)}%`;

/** "Odds: 3 lands by turn 3 93% · 4 by turn 4 80%." */
function LandOdds({ byTurn }: { byTurn: DeckStatsReport["mana"]["byTurn"] }) {
  if (byTurn.length === 0) return null;
  const odds = byTurn.map((b, i) => `${b.turn}${i === 0 ? " lands" : ""} by turn ${b.turn} ${pct(b.chance)}`).join(" · ");
  return <p className="text-sm">Odds: {odds}.</p>;
}

/** Removal's two kinds. A card can do both, so they don't add up to Removal's count. */
function CoverageNote({ coverage }: { coverage: CoverageCounts }) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <dl className="flex flex-wrap gap-x-4 gap-y-1">
        {COVERAGE.map((kind) => (
          <div key={kind.key} className="flex items-center gap-1.5">
            <dt>{kind.label}</dt>
            <dd className="font-mono">{coverage.counts[kind.key]}</dd>
          </div>
        ))}
      </dl>
      {coverage.both > 0 && <p className="text-muted-foreground">Some cards do both.</p>}
    </div>
  );
}

/** Lands and the jobs every deck needs, then (further down) basic lands and the card types. */
export function Fundamentals({
  report,
  part,
  cardsFor,
  coverage,
  onFind,
}: {
  report: DeckStatsReport;
  part: "fundamentals" | "types";
  cardsFor: CardsFor;
  /** Null until the cards' tags are loaded: no counts and no claim. */
  coverage: CoverageCounts | null;
  onFind: ((key: string) => void) | null;
}) {
  const heading = useId();
  const main = part === "fundamentals";
  const lines = report.stats.filter((l) =>
    main ? l.key === LANDS_LINE || l.group === "roles" : l.group === "types" || (l.group === "mana" && l.key !== LANDS_LINE),
  );
  if (lines.length === 0) return null;
  const title = main ? "Deck fundamentals" : "Basic lands and card types";
  const extraFor = (line: StatLine) => {
    if (line.key === LANDS_LINE) return <LandOdds byTurn={report.mana.byTurn} />;
    if (line.key === REMOVAL_ROLE_ID && coverage) return <CoverageNote coverage={coverage} />;
    return null;
  };
  return (
    <section
      data-tour={main ? "review.fundamentals" : undefined}
      aria-labelledby={heading}
      className="flex flex-col gap-2 border-t border-seam pt-4"
    >
      <h3 id={heading} className={SUBSECTION_TITLE}>
        {title}
      </h3>
      <StatRows label={title} lines={lines} cardsFor={cardsFor} onFind={onFind} extraFor={extraFor} />
    </section>
  );
}
