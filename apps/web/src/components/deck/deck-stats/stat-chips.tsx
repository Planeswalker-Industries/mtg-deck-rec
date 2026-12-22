"use client";

import { ArrowDown, ArrowUp, Check, CircleAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import type { CardSummary } from "@mtg/core/contract";
import {
  lineMoves,
  type ChangeMeaning,
  type CompareCard,
  type CompareMark,
  type DeckStatsReport,
  type StatChange,
  type TallyCard,
} from "@mtg/core/journey";
import { cn } from "cn";
import { Tip } from "@/components/ui/tip";
import { countTip, markTip, meaningWords } from "./stat-chip-copy";
import { useStatChips } from "./stat-preview";

/** Colour rows move in tenths of a source (a Signet is 0.8): read to one decimal when not whole. */
const SOURCE_DECIMALS = 1;

/** A chip's colour: green, plain ink, amber or red. */
export type ChipTone = "good" | "neutral" | "caution" | "bad";

/** Each status tint as `Alert` draws it; plain ink on a seam where there is nothing to judge. */
export const CHIP_TONE: Readonly<Record<ChipTone, string>> = {
  good: "border-success/40 bg-success/10 text-success",
  neutral: "border-seam text-foreground",
  caution: "border-warning/40 bg-warning/10 text-foreground [&>svg]:text-warning",
  bad: "border-destructive/40 bg-destructive/10 text-destructive",
};

interface ChipLook {
  tone: ChipTone;
  /** Null: nothing to judge, so no icon. */
  icon: LucideIcon | null;
}

/** A change's colour and icon. `up`: whether the count rises, which the arrow of a step closer follows. */
export function changeLook(meaning: ChangeMeaning, up: boolean): ChipLook {
  switch (meaning) {
    case "neutral":
      return { tone: "neutral", icon: null };
    case "closer":
      return { tone: "good", icon: up ? ArrowUp : ArrowDown };
    case "restored":
      return { tone: "good", icon: Check };
    case "below":
      return { tone: "bad", icon: ArrowDown };
    case "above":
      return { tone: "caution", icon: ArrowUp };
    case "further":
      return { tone: "caution", icon: TriangleAlert };
    case "violation":
      return { tone: "bad", icon: CircleAlert };
  }
}

/**
 * One chip by a card: a Deck stats line it would move ("Card advantage 36 → 37"), or how it compares with the card it
 * replaces ("Mana value 9 → 8"). The colour says what that means for the deck, and never alone: an icon shows it and
 * the words are read out.
 */
export interface StatChip extends ChipLook {
  key: string;
  /** What the chip shows. */
  label: string;
  /** What a screen reader hears, the judgement included: "Ramp: 9 to 8, below the target range". */
  spoken: string;
  /** What the chip means, opened by a tap or a hover (`stat-chip-copy`). */
  tip: string;
}

const formatCount = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(SOURCE_DECIMALS));

function lineChip({ key, group, label, from, to, target, meaning }: StatChange, ignored: boolean): StatChip {
  const needs = target && { from: Math.round(target.from), to: Math.round(target.to) };
  const counts = from === to ? "" : `${formatCount(from)} to ${formatCount(to)}, `;
  // A colour row is judged on its sources against what it needs. The chip shows the one that decided: the requirement
  // when the count holds, or moves the other way (taking out a black-heavy card leaves fewer sources, and needs fewer).
  const better = meaning === "closer" || meaning === "restored";
  const showNeeds = needs && needs.from !== needs.to && (from === to || (better ? to < from : to > from));
  const spokenNeeds = needs ? `needs ${needs.from} to ${needs.to}, ` : "";
  return {
    key,
    ...changeLook(meaning, showNeeds ? needs.to > needs.from : to >= from),
    label: showNeeds ? `${label} needs ${needs.from} → ${needs.to}` : `${label} ${formatCount(from)} → ${formatCount(to)}`,
    spoken: `${label}: ${counts}${spokenNeeds}${meaningWords(meaning, group, ignored)}`,
    tip: countTip({ group, label, count: to === from ? "same" : to > from ? "more" : "fewer", meaning, ignored }),
  };
}

/**
 * The Deck stats lines one card in and one card out would move, in Deck stats' order (`lineMoves`). The curve's bars
 * make no chip: a pair's mana value mark says the same thing once.
 */
export function statChips(report: DeckStatsReport, add: TallyCard | null, remove: TallyCard | null): StatChip[] {
  const ignored = new Set(report.stats.filter((s) => s.state === "ignored").map((s) => s.key));
  return lineMoves(report, add, remove).map((change) => lineChip(change, ignored.has(change.key)));
}

/** What comparing reads from a card, with its printed body and play rate when known (null when not). */
export function compareCardOf(
  card: CardSummary,
  power: string | null = null,
  toughness: string | null = null,
  inclusionRate: number | null = null,
): CompareCard {
  return { manaValue: card.manaValue, typeLine: card.typeLine, keywords: card.keywords, inclusionRate, power, toughness };
}

const MARK_LOOK: Readonly<Record<CompareMark["tone"], (up: boolean) => ChipLook>> = {
  better: (up) => ({ tone: "good", icon: up ? ArrowUp : ArrowDown }),
  neutral: () => ({ tone: "neutral", icon: null }),
  worse: () => ({ tone: "caution", icon: TriangleAlert }),
};

const markChip = (mark: CompareMark): StatChip => ({
  key: `compare:${mark.key}`,
  ...MARK_LOOK[mark.tone](mark.direction === "up"),
  label: mark.label,
  spoken: mark.detail,
  tip: markTip(mark),
});

/**
 * One chip, unchanged to the eye (owner, 2026-11-18), that opens its tip on a tap or a click, or while a mouse rests
 * on it.
 */
function Chip({ chip }: { chip: StatChip }) {
  const Icon = chip.icon;
  return (
    <li className="shrink-0">
      <Tip
        content={chip.tip}
        className={cn(
          "relative inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold whitespace-nowrap",
          // A taller target for a thumb without making the row taller.
          "after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
          CHIP_TONE[chip.tone],
        )}
      >
        {Icon && <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={2.75} />}
        <span aria-hidden>{chip.label}</span>
        <span className="sr-only">{chip.spoken}</span>
      </Tip>
    </li>
  );
}

/** The rows chips wrap into, in order: green, then plain, then amber and red. */
const CHIP_ROWS: readonly { name: string; tones: readonly ChipTone[] }[] = [
  { name: "better", tones: ["good"] },
  { name: "no concern", tones: ["neutral"] },
  { name: "to check", tones: ["bad", "caution"] },
];

/** A phone's scrolled row: what needs checking first, so none of it starts off screen. */
const PHONE_CHIP_ORDER: readonly ChipTone[] = ["bad", "caution", "good", "neutral"];

const ofTones = (chips: readonly StatChip[], tones: readonly ChipTone[]) => tones.flatMap((t) => chips.filter((c) => c.tone === t));

/**
 * Chips by a card. From `sm` they sit in up to three rows: green, plain, then amber and red (owner, 2026-12-14,
 * 2026-12-21); a row with nothing in it isn't drawn. Phones get one list, so a third colour never adds a row above ✓ and
 * ✕. `phoneRow` keeps that list to one line, red first, scrolled sideways like Add's role pills, so a card with many (a
 * land that fixes three colours) can't push the buttons under the Deck stats footer at 390×844; without it the list
 * wraps, in the rows' order. `ruled` sets the chips between seams, a part of the sheet of their own (Fix and Swap).
 * `className` goes on each list.
 */
export function ChipList({
  chips,
  label,
  phoneRow = false,
  ruled = false,
  className,
  tour,
}: {
  chips: readonly StatChip[];
  label: string;
  phoneRow?: boolean;
  ruled?: boolean;
  className?: string;
  /** The screen's tour id: the rows carry `<tour>.chips`. */
  tour?: string | undefined;
}) {
  if (chips.length === 0) return null;
  const rows = CHIP_ROWS.map(({ name, tones }) => ({ name, chips: ofTones(chips, tones) })).filter((row) => row.chips.length > 0);
  return (
    <div data-tour={tour && `${tour}.chips`} className={cn("flex flex-col gap-1.5", ruled && "border-y border-seam py-2.5")}>
      <ul
        aria-label={label}
        className={cn(
          "flex items-center gap-1.5 sm:hidden",
          phoneRow ? "-mx-4 overflow-x-auto px-4" : "flex-wrap",
          className,
          // "Safe" centring: a centred row wider than the screen starts at its first chip instead of cutting it off.
          phoneRow && "[&.justify-center]:justify-center-safe",
        )}
      >
        {ofTones(chips, phoneRow ? PHONE_CHIP_ORDER : CHIP_ROWS.flatMap((row) => row.tones)).map((chip) => (
          <Chip key={chip.key} chip={chip} />
        ))}
      </ul>
      {rows.map((row) => (
        <ul
          key={row.name}
          aria-label={`${label}: ${row.name}`}
          className={cn("flex flex-wrap items-center gap-1.5 max-sm:hidden", className)}
        >
          {row.chips.map((chip) => (
            <Chip key={chip.key} chip={chip} />
          ))}
        </ul>
      ))}
    </div>
  );
}

/**
 * The chips for the card on screen: one coming in, one going out, or both. `marks` (how the pair compares: mana value,
 * speed, body, play) come before the Deck stats lines of the same colour; outside the deck tool only the marks show.
 * `all` wraps every chip on a phone too (Fix, whose cards are sized for it); the swipe steps keep them to one scrolling
 * row there.
 */
export function StatChips({
  add,
  remove,
  marks = [],
  all = false,
  ruled = false,
  className,
  tour,
}: {
  add: CardSummary | null;
  remove: CardSummary | null;
  marks?: readonly CompareMark[];
  all?: boolean;
  /** Between seams, as Fix and Swap set them. */
  ruled?: boolean;
  className?: string;
  /** The screen's tour id, for the chips' `data-tour`. */
  tour?: string | undefined;
}) {
  const lines = useStatChips(add, remove);
  const chips = [...marks.map(markChip), ...lines];
  return <ChipList chips={chips} label="What this changes" phoneRow={!all} ruled={ruled} className={className} tour={tour} />;
}
