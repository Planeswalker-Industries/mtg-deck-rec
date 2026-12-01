"use client";

import { useId, useState, type ReactNode } from "react";
import Image from "next/image";
import { ChevronDown, Search } from "lucide-react";
import { CURVE_TOP_MANA_VALUE, type CardSort } from "@mtg/core/journey";
import {
  MANA_COLORS,
  matchesColors,
  matchesManaValue,
  matchesSearch,
  NO_COLOR_FILTER,
  type ColorFilter,
  type ManaColor,
} from "@mtg/core/collection";
import type { ColorIdentity } from "@mtg/core/contract";
import { MAX_SEARCH_QUERY_CHARS } from "@mtg/core/schemas";
import { cn } from "cn";
import { COLOR_NAMES, MANA_SYMBOL_URL } from "@/components/deck/color-identity";
import { DeckViewToggle, SortMenu, type DeckView } from "@/components/decks/deck-view";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The five colour wedges of the multicolour toggle, in WUBRG order, as Scryfall's own pips colour them. */
const MULTICOLOR_WEDGES = "conic-gradient(#f8f6d8 0 20%, #0e68ab 0 40%, #3a3531 0 60%, #d3202a 0 80%, #00733e 0)";
/** Size of a mana symbol inside its toggle, in px (the toggle's `size-7`). */
const SYMBOL_PX = 28;
/** One pip per mana value from 0 to the curve's top, which also takes everything above it. */
const MANA_VALUES = Array.from({ length: CURVE_TOP_MANA_VALUE + 1 }, (_, mv) => mv);
/** The seams between a pip row's cells, as between the home page's Popular Commanders rows. */
const CELL_RULE = "divide-seam";
/**
 * One cell of a pip row: a pip or the chevron. 44 px tall, and an eighth of a 390 px phone's sheet is wider than that,
 * so every cell is a full touch target. The focus ring sits inside the cell, as on the home page's tabs.
 */
const CELL =
  "relative flex h-11 min-w-0 items-center justify-center transition-colors focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-primary";

const count = (n: number) => n.toLocaleString("en-US");

/** What the shared filters pick: the search box, the colour pips and the mana value pips. */
export interface CardFilterValue {
  query: string;
  colors: ColorFilter;
  manaValues: ReadonlySet<number>;
}

export const EMPTY_CARD_FILTERS: CardFilterValue = { query: "", colors: NO_COLOR_FILTER, manaValues: new Set() };

/** Whether any of the shared filters is set. */
export function hasCardFilters(value: CardFilterValue): boolean {
  const { colors } = value;
  return value.query.trim() !== "" || colors.colors.size > 0 || colors.colorless || colors.multicolor || value.manaValues.size > 0;
}

/** Whether a card passes the shared filters; `name` is the name the page shows, `tags` what the search also reads. */
export function matchesCardFilters(
  card: { colorIdentity: ColorIdentity; manaValue: number },
  name: string,
  tags: readonly string[],
  value: CardFilterValue,
): boolean {
  return (
    matchesColors(card.colorIdentity, value.colors) &&
    matchesManaValue(card.manaValue, value.manaValues, CURVE_TOP_MANA_VALUE) &&
    matchesSearch(name, tags, value.query)
  );
}

/**
 * The filter sheet a card list sits under (the collection, the assemble checklist): the colour pips with a chevron at
 * the row's end that opens and closes the search box and the mana value pips under them, then the bottom row:
 * `leading` (Assemble's Hide found) and the shown count with Clear filters, beside Images/List and Sort. Controlled: the page holds every value. `slot` sits after the mana value pips (the collection's
 * Set picker). Without `onViewChange` the Images/List toggle is hidden (the collection while editing).
 */
export function CardFilters({
  label,
  searchLabel,
  placeholder = "Search by name or what it does",
  value,
  onChange,
  count: shownCount,
  filtering = hasCardFilters(value),
  onClear = () => onChange(EMPTY_CARD_FILTERS),
  sort,
  onSortChange,
  view,
  onViewChange,
  slot,
  leading,
}: {
  /** The search region's name, e.g. "Filter your collection". */
  label: string;
  /** The search box's name, e.g. "Search your collection by card name or what it does". */
  searchLabel: string;
  /** The search box's hint; say what it reads (a deck has no Tagger tags, so no "what it does"). */
  placeholder?: string;
  value: CardFilterValue;
  onChange: (value: CardFilterValue) => void;
  /** Cards shown and in all, with Clear filters, bottom left. Left out where the page counts elsewhere (Assemble). */
  count?: { shown: number; total: number } | undefined;
  /** Whether anything is filtered, the page's own filters included; defaults to the shared ones. */
  filtering?: boolean;
  /** Clears every filter, the page's own included; defaults to the shared ones. */
  onClear?: () => void;
  sort: CardSort;
  onSortChange: (sort: CardSort) => void;
  view: DeckView;
  onViewChange?: ((view: DeckView) => void) | undefined;
  slot?: ReactNode;
  /** Bottom left, before the count when there is one (Assemble's Hide found). */
  leading?: ReactNode;
}) {
  const { colors } = value;
  const setColors = (next: ColorFilter) => onChange({ ...value, colors: next });
  const [open, setOpen] = useState(true);
  const foldId = useId();
  // Folded away, a search or a mana value still filters: the chevron says so, or the list would shrink for no reason.
  const hiddenFilters = !open && (value.query.trim() !== "" || value.manaValues.size > 0);

  function toggleColor(color: ManaColor) {
    const next = new Set(colors.colors);
    if (next.has(color)) next.delete(color);
    else next.add(color);
    setColors({ ...colors, colors: next });
  }

  function toggleManaValue(mv: number) {
    const next = new Set(value.manaValues);
    if (next.has(mv)) next.delete(mv);
    else next.add(mv);
    onChange({ ...value, manaValues: next });
  }

  return (
    <div
      role="search"
      aria-label={label}
      // Pinned while scrolling from sm up. On a phone the panel is a third of the screen, so it scrolls away with the page.
      className="sheet z-20 flex flex-col gap-3 p-4 max-sm:-mx-4 sm:sticky sm:top-0"
    >
      {/*
        The colour pips and the chevron always show; the search box and the mana value pips open and close under them.
        Eight equal cells a row, seams between them, so the two pip rows line up.
      */}
      <div className={cn("grid grid-cols-8 divide-x", CELL_RULE)}>
        <div role="group" aria-label="Colors" className={cn("col-span-7 grid grid-cols-7 divide-x", CELL_RULE)}>
          {MANA_COLORS.map((color) => (
            <PipToggle key={color} label={COLOR_NAMES[color] ?? color} on={colors.colors.has(color)} onToggle={() => toggleColor(color)}>
              <Image src={MANA_SYMBOL_URL(color)} alt="" width={SYMBOL_PX} height={SYMBOL_PX} unoptimized className="size-7" />
            </PipToggle>
          ))}
          <PipToggle label="Colorless" on={colors.colorless} onToggle={() => setColors({ ...colors, colorless: !colors.colorless })}>
            <Image src={MANA_SYMBOL_URL("C")} alt="" width={SYMBOL_PX} height={SYMBOL_PX} unoptimized className="size-7" />
          </PipToggle>
          <PipToggle
            label="Multicolor: only cards with every selected color"
            on={colors.multicolor}
            onToggle={() => setColors({ ...colors, multicolor: !colors.multicolor })}
          >
            <span aria-hidden className="size-7 rounded-full ring-1 ring-foreground/40" style={{ background: MULTICOLOR_WEDGES }} />
          </PipToggle>
        </div>
        {/* The chevron alone, as on the card groups' headings: espresso, so it reads as pressable. */}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={foldId}
          aria-label={`Search and mana value${hiddenFilters ? " (filtering)" : ""}`}
          onClick={() => setOpen(!open)}
          className={cn(CELL, "text-primary hover:bg-(--paper-raised)/40")}
        >
          <ChevronDown
            aria-hidden
            className={cn("size-5 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")}
          />
          {hiddenFilters && <span aria-hidden className="absolute top-1.5 right-1.5 size-2 rounded-full bg-primary" />}
        </button>
      </div>
      {/* -mt-3 cancels the sheet's gap: the gap lives inside the fold, so it closes with it. */}
      <Fold open={open} id={foldId} className="-mt-3">
        <div className="flex flex-col gap-3 pt-3">
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={value.query}
              onChange={(e) => onChange({ ...value, query: e.target.value })}
              maxLength={MAX_SEARCH_QUERY_CHARS}
              placeholder={placeholder}
              aria-label={searchLabel}
              className="pl-9"
            />
          </div>
          <div role="group" aria-label="Mana value" className={cn("grid grid-cols-8 divide-x", CELL_RULE)}>
            {MANA_VALUES.map((mv) => {
              const top = mv === CURVE_TOP_MANA_VALUE;
              return (
                <PipToggle
                  key={mv}
                  label={top ? `Mana value ${mv} or more` : `Mana value ${mv}`}
                  on={value.manaValues.has(mv)}
                  onToggle={() => toggleManaValue(mv)}
                >
                  <Image src={MANA_SYMBOL_URL(String(mv))} alt="" width={SYMBOL_PX} height={SYMBOL_PX} unoptimized className="size-7" />
                  {top && (
                    <span aria-hidden className="absolute -top-1 -right-1.5 font-mono text-sm leading-none font-normal">
                      +
                    </span>
                  )}
                </PipToggle>
              );
            })}
          </div>
          {/* The collection's Set picker opens and closes with the search box. */}
          {slot}
        </div>
      </Fold>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {leading}
          {shownCount && (
            <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground tabular-nums" aria-live="polite">
              {filtering ? `Showing ${count(shownCount.shown)} of ${count(shownCount.total)} cards.` : `${count(shownCount.total)} cards.`}
              {filtering && (
                <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={onClear}>
                  Clear filters
                </Button>
              )}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1">
          {onViewChange && <DeckViewToggle view={view} onChange={onViewChange} className="self-center" />}
          <SortMenu sort={sort} onChange={onSortChange} />
        </div>
      </div>
    </div>
  );
}

/**
 * A part of the panel that folds away: its height closes while it fades, and folded it leaves the tab order. Any gap
 * above it belongs inside it (padding), so the gap folds away too.
 */
function Fold({ open, id, className, children }: { open: boolean; id: string; className?: string; children: ReactNode }) {
  return (
    <div
      id={id}
      inert={!open}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        className,
      )}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

/**
 * A filter pip, one cell of its row: dimmed while off (still legible, so it reads as a choice rather than disabled).
 * On, it is lit and marked as the home page's selected tab is: a lighter patch of paper and a thick espresso bar
 * along its foot.
 */
function PipToggle({ label, on, onToggle, children }: { label: string; on: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={onToggle}
      className={cn(
        CELL,
        "group",
        on
          ? "bg-(--paper-raised)/70 after:absolute after:inset-x-0 after:-bottom-px after:h-1 after:bg-primary"
          : "hover:bg-(--paper-raised)/40",
      )}
    >
      <span className={cn("relative flex transition-opacity", on ? "opacity-100" : "opacity-60 group-hover:opacity-85")}>{children}</span>
    </button>
  );
}
