"use client";

import type { ReactNode } from "react";
import Image from "next/image";
import { Search } from "lucide-react";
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
import { PHONE_HIT_AREA } from "@/lib/constants";

/** The five colour wedges of the multicolour toggle, in WUBRG order, as Scryfall's own pips colour them. */
const MULTICOLOR_WEDGES = "conic-gradient(#f8f6d8 0 20%, #0e68ab 0 40%, #3a3531 0 60%, #d3202a 0 80%, #00733e 0)";
/** Size of a mana symbol inside its toggle, in px (the toggle's `size-7`). */
const SYMBOL_PX = 28;
/** One pip per mana value from 0 to the curve's top, which also takes everything above it. */
const MANA_VALUES = Array.from({ length: CURVE_TOP_MANA_VALUE + 1 }, (_, mv) => mv);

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
 * The filter sheet a card list sits under (the collection, the assemble checklist): search, colour pips, mana value
 * pips, then the shown count with Clear filters beside Images/List and Sort. Controlled: the page holds every value.
 * `slot` sits after the pips (the collection's Set picker), `extra` under them (Assemble's Hide found). Without
 * `onViewChange` the Images/List toggle is hidden (the collection while editing).
 */
export function CardFilters({
  label,
  searchLabel,
  value,
  onChange,
  shown,
  total,
  filtering = hasCardFilters(value),
  onClear = () => onChange(EMPTY_CARD_FILTERS),
  sort,
  onSortChange,
  view,
  onViewChange,
  slot,
  extra,
}: {
  /** The search region's name, e.g. "Filter your collection". */
  label: string;
  /** The search box's name, e.g. "Search your collection by card name or what it does". */
  searchLabel: string;
  value: CardFilterValue;
  onChange: (value: CardFilterValue) => void;
  shown: number;
  total: number;
  /** Whether anything is filtered, the page's own filters included; defaults to the shared ones. */
  filtering?: boolean;
  /** Clears every filter, the page's own included; defaults to the shared ones. */
  onClear?: () => void;
  sort: CardSort;
  onSortChange: (sort: CardSort) => void;
  view: DeckView;
  onViewChange?: ((view: DeckView) => void) | undefined;
  slot?: ReactNode;
  extra?: ReactNode;
}) {
  const { colors } = value;
  const setColors = (next: ColorFilter) => onChange({ ...value, colors: next });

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
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          value={value.query}
          onChange={(e) => onChange({ ...value, query: e.target.value })}
          maxLength={MAX_SEARCH_QUERY_CHARS}
          placeholder="Search by name or what it does"
          aria-label={searchLabel}
          className="pl-9"
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <div role="group" aria-label="Colors" className="flex flex-wrap gap-1.5">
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
        {/* gap-1: eight 40 px pips fit a 390 px phone on one line. */}
        <div role="group" aria-label="Mana value" className="flex flex-wrap gap-1">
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
                  <span aria-hidden className="absolute -top-0.5 right-0 font-mono text-sm leading-none font-normal">
                    +
                  </span>
                )}
              </PipToggle>
            );
          })}
        </div>
        {slot && <div className="w-full sm:ml-auto sm:w-auto">{slot}</div>}
      </div>
      {extra}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground tabular-nums" aria-live="polite">
          {filtering ? `Showing ${count(shown)} of ${count(total)} cards.` : `${count(total)} cards.`}
          {filtering && (
            <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={onClear}>
              Clear filters
            </Button>
          )}
        </p>
        <div className="flex items-center gap-1">
          {onViewChange && <DeckViewToggle view={view} onChange={onViewChange} className="self-center" />}
          <SortMenu sort={sort} onChange={onSortChange} />
        </div>
      </div>
    </div>
  );
}

/** A filter pip: dimmed while off, lit when on. */
function PipToggle({ label, on, onToggle, children }: { label: string; on: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={onToggle}
      className={cn(
        PHONE_HIT_AREA,
        "flex size-10 items-center justify-center rounded-full transition-opacity",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
        on ? "opacity-100" : "opacity-35 hover:opacity-60",
      )}
    >
      {children}
    </button>
  );
}
