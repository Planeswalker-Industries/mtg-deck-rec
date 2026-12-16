"use client";

import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, CircleAlert, TriangleAlert, X } from "lucide-react";
import { BRACKET_LINE, CURVE_LINE, statRing, towardTarget, type DeckStatsReport } from "@mtg/core/journey";
import { cn } from "cn";
import { LABEL_TITLE } from "@/lib/constants";
import { LEVEL } from "./level";
import { ScoreRing } from "./score-ring";
import { offWords } from "./stat-ring";

/** A stat that is off, as the summary names it, or a stat the card on screen moves (the spotlight). */
interface SummaryChip {
  /** The ring's `data-stat` (a stat's key, `CURVE_LINE`, `BRACKET_LINE`). */
  key: string;
  label: string;
  tone: "good" | "warn" | "bad";
  /** The chip's icon: which way the count goes, or the stat's state. */
  icon: typeof ArrowUp;
  /** For screen readers: what the chip says beyond its label. */
  spoken: string;
}

const TONE: Record<SummaryChip["tone"], string> = {
  good: "border-success/40 bg-success/10 text-success",
  warn: "border-warning/40 bg-warning/10 text-warning",
  bad: "border-destructive/40 bg-destructive/10 text-destructive",
};

/**
 * The stats the card on screen moves, with whether each move is toward its target: every stat whose count or target
 * changes, then the curve and the bracket when the card changes where they stand. Better ones first.
 */
export function movedStats(report: DeckStatsReport, after: DeckStatsReport): SummaryChip[] {
  const afterByKey = new Map(after.stats.map((s) => [s.key, s]));
  const chips: SummaryChip[] = report.stats.flatMap((stat) => {
    const next = afterByKey.get(stat.key);
    if (!next || (next.value === stat.value && next.target === stat.target)) return [];
    const delta = next.value - stat.value;
    const better = towardTarget(stat.value, stat.target, delta, stat.group === "colours", next.target);
    // A colour whose count holds while its requirement moves has no direction of its own: its arrow follows the tone.
    const up = delta === 0 ? better : delta > 0;
    return [
      {
        key: stat.key,
        label: stat.label,
        tone: better ? "good" : "bad",
        icon: up ? ArrowUp : ArrowDown,
        spoken: `${stat.value} to ${next.value}, ${better ? "toward" : "away from"} the target`,
      } satisfies SummaryChip,
    ];
  });
  if (after.curve.cardsOff !== report.curve.cardsOff) {
    const better = after.curve.cardsOff < report.curve.cardsOff;
    chips.push({
      key: CURVE_LINE,
      label: "Mana curve",
      tone: better ? "good" : "bad",
      icon: better ? Check : X,
      spoken: better ? "closer to the usual spread" : "further from the usual spread",
    });
  }
  const bracketOk = (r: DeckStatsReport) => r.bracket.ok && !r.bracket.under;
  if (bracketOk(after) !== bracketOk(report)) {
    const better = bracketOk(after);
    chips.push({
      key: BRACKET_LINE,
      label: `Bracket ${report.bracket.chosen}`,
      tone: better ? "good" : "bad",
      icon: better ? Check : X,
      spoken: better ? `fits bracket ${report.bracket.chosen}` : `no longer fits bracket ${report.bracket.chosen}`,
    });
  }
  return [...chips.filter((c) => c.tone === "good"), ...chips.filter((c) => c.tone !== "good")];
}

/** The stats that are off, each with how far: "Ramp 6 over", "White sources 4 short", then the curve and the bracket. */
function offStats(report: DeckStatsReport): SummaryChip[] {
  const chips: SummaryChip[] = report.stats.flatMap((stat) => {
    if (stat.state !== "off") return [];
    const minimum = stat.group === "colours";
    const { zone } = statRing(stat.value, stat.target, stat.ok, minimum);
    const words = offWords(stat.value, stat.target, zone === "over");
    const warn = zone === "low";
    return [
      {
        key: stat.key,
        label: `${stat.label} ${words}`,
        tone: warn ? "warn" : "bad",
        icon: warn ? TriangleAlert : CircleAlert,
        spoken: "",
      } satisfies SummaryChip,
    ];
  });
  if (report.curve.state === "off") {
    chips.push({ key: CURVE_LINE, label: "Mana curve", tone: "warn", icon: TriangleAlert, spoken: "off" });
  }
  if (report.bracket.state !== "ok") {
    const under = report.bracket.state === "under";
    chips.push({
      key: BRACKET_LINE,
      label: `${under ? "Under" : "Over"} bracket ${report.bracket.chosen}`,
      tone: under ? "warn" : "bad",
      icon: under ? TriangleAlert : CircleAlert,
      spoken: "",
    });
  }
  return chips;
}

function ChipRow({ chips, label, onPick }: { chips: readonly SummaryChip[]; label: string; onPick: (key: string) => void }) {
  if (chips.length === 0) return null;
  return (
    <ul aria-label={label} className="flex flex-wrap gap-1.5">
      {chips.map((chip) => {
        const Icon = chip.icon;
        return (
          <li key={chip.key}>
            <button
              type="button"
              onClick={() => onPick(chip.key)}
              className={cn(
                "relative inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold whitespace-nowrap",
                "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                // A taller target for a thumb without making the row taller.
                "after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
                TONE[chip.tone],
              )}
            >
              <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={2.75} />
              {chip.label}
              {chip.spoken && <span className="sr-only">: {chip.spoken}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The top of Deck stats (owner, 2026-12-16): what the sheet is for, before any ring. The deck's score as a big ring,
 * its level, how many stats are on target and against what, then a chip for each stat that is off, saying how far; a
 * chip scrolls to its ring (`onPick`). The card on screen is on the table already, so the summary never repeats it:
 * the segments it would fill or empty blink green or red on the ring (`after`). `corner` sits top right: the Budget gear.
 */
export function StatsSummary({
  report,
  after,
  corner,
  onPick,
}: {
  report: DeckStatsReport;
  after: DeckStatsReport | null;
  corner?: ReactNode;
  onPick: (key: string) => void;
}) {
  const { word, text } = LEVEL[report.level];
  const off = offStats(report);
  return (
    <section aria-label="Deck score" className="flex flex-col gap-3">
      <div className="flex items-start gap-4">
        <span data-tour="deck-stats.score" className="flex min-w-0 flex-1 items-center gap-4">
          <ScoreRing level={report.level} okCount={report.okCount} total={report.total} size="hero" after={after?.okCount} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className={cn("font-heading text-2xl leading-tight font-semibold", text)}>{word}</span>
            <span className="text-sm">
              <span className="font-mono">{report.okCount}</span> of <span className="font-mono">{report.total}</span> stats on target
            </span>
            <span className="text-xs text-muted-foreground">Against {report.label}</span>
            {after && after.okCount !== report.okCount && (
              <span className="sr-only">
                , {after.okCount} of {after.total} with this card
              </span>
            )}
          </span>
        </span>
        {corner}
      </div>
      {off.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className={cn(LABEL_TITLE, "text-muted-foreground")}>Needs work</h3>
          <ChipRow chips={off} label="Stats off target" onPick={onPick} />
        </div>
      )}
    </section>
  );
}
