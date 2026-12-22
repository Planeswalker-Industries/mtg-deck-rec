"use client";

import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, CircleAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import { BRACKET_LINE, CURVE_LINE, statChanges, type DeckStatsReport } from "@mtg/core/journey";
import { cn } from "cn";
import { LABEL_TITLE, SCORE_WORD } from "@/lib/constants";
import { LEVEL } from "./level";
import { lineStatus, statusWords } from "../review/range-bar";
import { ScoreRing } from "./score-ring";
import { meaningWords } from "./stat-chip-copy";
import { CHIP_TONE, changeLook, type ChipTone } from "./stat-chips";
import { offWords } from "./stat-ring";

/** A stat that is off, as the summary names it, or a stat the card on screen moves (the spotlight). */
interface SummaryChip {
  /** The ring's `data-stat` (a stat's key, `CURVE_LINE`, `BRACKET_LINE`). */
  key: string;
  label: string;
  tone: ChipTone;
  /** The chip's icon: which way the count goes, or the stat's state. Null: nothing to judge. */
  icon: LucideIcon | null;
  /** For screen readers: what the chip says beyond its label. */
  spoken: string;
}

/**
 * The stats the card on screen moves, each judged as Review judges a change (`statChanges`): every stat whose count or
 * target changes, then the curve and the bracket. Green ones first, then plain, then the rest.
 */
export function movedStats(report: DeckStatsReport, after: DeckStatsReport): SummaryChip[] {
  const ignored = new Set(after.stats.filter((s) => s.state === "ignored").map((s) => s.key));
  const chips: SummaryChip[] = statChanges(report, after).map((change) => ({
    key: change.key,
    label: change.key === BRACKET_LINE ? `${change.label} ${report.bracket.chosen}` : change.label,
    ...changeLook(change.meaning, change.to >= change.from),
    spoken: `${change.from} to ${change.to}, ${meaningWords(change.meaning, change.group, ignored.has(change.key))}`,
  }));
  const rank = ({ tone }: SummaryChip) => (tone === "good" ? 0 : tone === "neutral" ? 1 : 2);
  return chips.sort((a, b) => rank(a) - rank(b));
}

/** The stats that are off, each with how far: "Ramp 6 over", "White sources 4 short", then the curve and the bracket. */
function offStats(report: DeckStatsReport): SummaryChip[] {
  const chips: SummaryChip[] = report.stats.flatMap((stat) => {
    const status = lineStatus(stat);
    if (status !== "below" && status !== "above") return [];
    const above = status === "above";
    return [
      {
        key: stat.key,
        label: `${stat.label} ${offWords(stat.value, stat.target, above)}`,
        tone: above ? "caution" : "bad",
        icon: above ? ArrowUp : ArrowDown,
        spoken: statusWords(status, stat.group === "colours").toLowerCase(),
      } satisfies SummaryChip,
    ];
  });
  if (report.curve.state === "off") {
    chips.push({ key: CURVE_LINE, label: "Mana curve", tone: "caution", icon: TriangleAlert, spoken: "off the usual spread" });
  }
  if (report.bracket.state !== "ok") {
    const under = report.bracket.state === "under";
    chips.push({
      key: BRACKET_LINE,
      label: `${under ? "Under" : "Over"} bracket ${report.bracket.chosen}`,
      tone: under ? "caution" : "bad",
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
                CHIP_TONE[chip.tone],
              )}
            >
              {Icon && <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={2.75} />}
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
            <span className={cn(SCORE_WORD, text)}>{word}</span>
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
          <h3 className={cn(LABEL_TITLE, "text-muted-foreground")}>To review</h3>
          <ChipRow chips={off} label="Stats off target" onPick={onPick} />
        </div>
      )}
    </section>
  );
}
