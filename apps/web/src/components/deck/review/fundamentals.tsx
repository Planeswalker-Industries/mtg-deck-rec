"use client";

import { useId, useState, type ReactNode } from "react";
import { COVERAGE, WIPE_KINDS, type CoverageCounts, type DeckStatsReport, type StatLine, type WipeCounts } from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";
import { ChevronDown } from "lucide-react";
import { cn } from "cn";
import { FOCUS_RING, REGION_TITLE } from "@/lib/constants";
import { CardStrip } from "./card-strip";
import { ReviewDisclosure } from "./disclosure";
import { FindButton, type Finder } from "./find-button";
import { countingNote, findLabel, landOdds, LANDS_LINE, LineIcon, lineName, REMOVAL_ROLE_ID } from "./line-meta";
import { lineStatus, LineTally, RangeBar, StatusNote } from "./range-bar";

/** The deck's cards counted in a line, for its row's detail. */
export type CardsFor = (line: StatLine) => readonly DeckEntry[];

/**
 * One line as a row: icon, name, count and range bar, opened by a press to what it counts, its cards and, when it is
 * off, Find. The row lays out by its container's width, so it reads the same in a wide sheet and a narrow one.
 */
export function StatRow({
  line,
  entries,
  find,
  extra,
  feature = false,
  tourTarget,
}: {
  line: StatLine;
  entries: readonly DeckEntry[];
  find: Finder | null;
  /** More for the detail: the Lands row's odds, Removal's two kinds and mass removal's own. */
  extra?: ReactNode;
  /** A fundamental: from `lg` a larger icon, name and count. */
  feature?: boolean;
  /** The row's `data-tour` id: Review's tour explains a range bar on one row, not the whole list. */
  tourTarget?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const minimum = line.group === "colours";
  const status = lineStatus(line);
  const off = status === "below" || status === "above";
  const name = lineName(line);
  const counting = countingNote(line);
  return (
    <li className="flex flex-col">
      <button
        type="button"
        data-tour={tourTarget}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          FOCUS_RING,
          "grid min-h-11 w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 rounded-md py-2 text-left @xl:grid-cols-[auto_11rem_3rem_minmax(0,1fr)_auto]",
          feature && "lg:py-1 lg:@xl:grid-cols-[auto_16rem_4rem_minmax(0,1fr)_auto]",
        )}
      >
        {/* The same ground for every fundamental: warmth, never a verdict. */}
        <span
          className={cn(
            "col-start-1 row-start-1 flex",
            feature && "lg:size-10 lg:items-center lg:justify-center lg:rounded-full lg:bg-secondary lg:inset-ring lg:inset-ring-brass/50",
          )}
        >
          <LineIcon line={line} className={feature ? "lg:size-6 lg:stroke-2 lg:text-foreground" : undefined} />
        </span>
        <span className="col-start-2 row-start-1 flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className={cn("font-semibold", feature && "lg:text-lg lg:leading-tight")}>{name}</span>
          <StatusNote line={line} />
        </span>
        <span className={cn("col-start-3 row-start-1 text-right font-mono text-xl", feature && "lg:border-l lg:border-seam lg:text-2xl")}>
          {line.value}
        </span>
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
          {counting && <p className="text-sm text-muted-foreground">{counting}</p>}
          {extra}
          {entries.length > 0 ? (
            <CardStrip entries={entries} label={`${name}: cards in your deck`} />
          ) : (
            line.value === 0 && <p className="text-sm">None in your deck yet.</p>
          )}
          <p className="text-sm">
            <LineTally line={line} />
          </p>
          {off && find && (
            <FindButton find={find} lineKey={line.key} label={findLabel(line.label, status === "above")} className="self-start" />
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
  find,
  extraFor,
  feature = false,
}: {
  label: string;
  lines: readonly StatLine[];
  cardsFor: CardsFor;
  find: Finder | null;
  extraFor?: (line: StatLine) => ReactNode;
  feature?: boolean;
}) {
  return (
    <div className="@container">
      <ul aria-label={label} className="flex flex-col divide-y divide-seam">
        {lines.map((line, i) => (
          <StatRow
            key={line.key}
            line={line}
            entries={cardsFor(line)}
            find={find}
            extra={extraFor?.(line)}
            feature={feature}
            tourTarget={feature && i === 0 ? "review.range" : undefined}
          />
        ))}
      </ul>
    </div>
  );
}

/** "Board wipes 1 · Damage-based sweepers 2 (1 damage, 13 damage)"; empty when no kind is known of any. */
const wipeKindsText = ({ counts, amounts }: WipeCounts): string =>
  WIPE_KINDS.filter(({ key }) => counts[key] > 0)
    .map(({ key, label }) => {
      const numbers = key === "damage" && amounts.length > 0 ? ` (${amounts.join(", ")})` : "";
      return `${label} ${counts[key]}${numbers}`;
    })
    .join(" · ");

/** Removal's two kinds. A card can do both, so they don't add up to Removal's count. */
function CoverageNote({ coverage }: { coverage: CoverageCounts }) {
  const kinds = coverage.kinds && wipeKindsText(coverage.kinds);
  return (
    <div className="flex flex-col gap-1 text-sm">
      <dl className="flex flex-wrap gap-x-4 gap-y-1">
        {COVERAGE.map((kind) => (
          <div key={kind.key} className="flex flex-wrap items-center gap-x-1.5">
            <dt>{kind.label}</dt>
            <dd className="font-mono">{coverage.counts[kind.key]}</dd>
            {kind.key === "massRemoval" && kinds && <dd className="basis-full text-muted-foreground">{kinds}</dd>}
          </div>
        ))}
      </dl>
      {coverage.both > 0 && <p className="text-muted-foreground">Some cards do both.</p>}
    </div>
  );
}

/** "5 of 7 in range · 1 ignored": where a closed part stands. An ignored line is named apart, never counted in range. */
function rangeSummary(lines: readonly StatLine[]): string {
  const ignored = lines.filter((l) => l.state === "ignored").length;
  const counted = lines.length - ignored;
  const passed = lines.filter((l) => l.state === "ok").length;
  return [counted > 0 ? `${passed} of ${counted} in range` : null, ignored > 0 ? `${ignored} ignored` : null]
    .filter((part) => part !== null)
    .join(" · ");
}

/** Lands and the jobs every deck needs, then (further down, closed until asked for) basic lands and the card types. */
export function Fundamentals({
  report,
  part,
  cardsFor,
  coverage,
  find,
}: {
  report: DeckStatsReport;
  part: "fundamentals" | "types";
  cardsFor: CardsFor;
  /** Null until the cards' tags are loaded: no counts and no claim. */
  coverage: CoverageCounts | null;
  find: Finder | null;
}) {
  const heading = useId();
  const main = part === "fundamentals";
  const lines = report.stats.filter((l) =>
    main ? l.key === LANDS_LINE || l.group === "roles" : l.group === "types" || (l.group === "mana" && l.key !== LANDS_LINE),
  );
  if (lines.length === 0) return null;
  const title = main ? "Deck fundamentals" : "Basic lands and card types";
  const extraFor = (line: StatLine) => {
    if (line.key === LANDS_LINE) {
      const odds = landOdds(report.mana.byTurn);
      return odds && <p className="text-sm">{odds}</p>;
    }
    if (line.key === REMOVAL_ROLE_ID && coverage) return <CoverageNote coverage={coverage} />;
    return null;
  };
  const rows = <StatRows label={title} lines={lines} cardsFor={cardsFor} find={find} extraFor={extraFor} feature={main} />;
  if (!main) {
    return (
      <ReviewDisclosure title={title} summary={rangeSummary(lines)}>
        {rows}
      </ReviewDisclosure>
    );
  }
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-2 border-t border-seam pt-4">
      <h3 id={heading} className={REGION_TITLE}>
        {title}
      </h3>
      {rows}
    </section>
  );
}
