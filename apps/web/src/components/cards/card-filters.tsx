"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { ListFilter, Search, X } from "lucide-react";
import { motion, useDragControls, useReducedMotion, type PanInfo } from "motion/react";
import { CURVE_TOP_MANA_VALUE, type CardSort } from "@mtg/core/journey";
import {
  MANA_COLORS,
  matchesColors,
  matchesManaValue,
  matchesSearchText,
  NO_COLOR_FILTER,
  type ColorFilter,
  type ManaColor,
} from "@mtg/core/collection";
import type { ColorIdentity } from "@mtg/core/contract";
import { MAX_SEARCH_QUERY_CHARS } from "@mtg/core/schemas";
import { cn } from "cn";
import { FilterWheel, hubOpacity, usePop, WheelButton, type WheelAnchor, type WheelSegment } from "@/components/cards/filter-wheel";
import { MulticolorSymbol } from "@/components/cards/mana-pip-toggle";
import { COLOR_NAMES, MANA_SYMBOL_URL } from "@/components/deck/color-identity";
import { DeckViewToggle, SortMenu, type DeckView } from "@/components/decks/deck-view";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCloseOnBack } from "@/lib/close-on-back";

/** One pip per mana value from 0 to the curve's top, which also takes everything above it. */
const MANA_VALUES = Array.from({ length: CURVE_TOP_MANA_VALUE + 1 }, (_, mv) => mv);
/** The floating filter button and its overlay sit over the page but under dialogs and the card zoom. */
const FLOATING_LAYER = "z-40";
/** From this width up (Tailwind's `sm`) the filters are the sticky bar and a wheel opens as a popover under its button. */
const BAR_MIN_WIDTH_PX = 640;

const count = (n: number) => n.toLocaleString("en-US");

/**
 * The colour wheel's wedges, clockwise from the top: WUBRG round the wheel as on the colour pie, with Colorless at the
 * bottom between Black and Red. Each colour is the pie's own pastel, mixed a little into the paper so it melds.
 */
const WHEEL_COLORS: readonly { key: ManaColor | "C"; fill: string }[] = [
  { key: "W", fill: "color-mix(in oklch, #fbf6d2 85%, var(--paper))" },
  { key: "U", fill: "color-mix(in oklch, #a9d6f2 85%, var(--paper))" },
  { key: "B", fill: "color-mix(in oklch, #c9c0bb 85%, var(--paper))" },
  { key: "C", fill: "color-mix(in oklch, #ddd4c8 85%, var(--paper))" },
  { key: "R", fill: "color-mix(in oklch, #eeab92 85%, var(--paper))" },
  { key: "G", fill: "color-mix(in oklch, #a3cfab 85%, var(--paper))" },
];
/** Every mana value wedge: a brass wash on the paper. */
const MANA_WEDGE_FILL = "color-mix(in oklch, var(--brass-light) 55%, var(--paper))";
/** A pip in a wheel's wedge, and the smaller pips in the button that opens it. */
const WHEEL_PIP_PX = 32;
const BUTTON_PIP_PX = 20;
/** The multicolour pip in the colour wheel's hub, a size up from the wedges' pips. */
const WHEEL_HUB_PIP_PX = 40;
/** The overlay folds back a little while a wheel is open over it, so the wheel has the middle of the screen. */
const SHRUNK_OVERLAY_SCALE = 0.94;
/** A swipe down this far, or this fast, on the overlay's top bar closes it. */
const OVERLAY_DISMISS_PX = 80;
const OVERLAY_DISMISS_VELOCITY_PX_S = 500;

/** Which colour pips show: every colour, colorless and multicolor unless the page narrows them (a deck's own colours). */
export interface CardFilterPips {
  colors: readonly ManaColor[];
  colorless: boolean;
  multicolor: boolean;
}

const ALL_PIPS: CardFilterPips = { colors: MANA_COLORS, colorless: true, multicolor: true };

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

/** Whether a card passes the shared filters; `searchText` is what the search box reads of it (cardSearchText). */
export function matchesCardFilters(
  card: { colorIdentity: ColorIdentity; manaValue: number },
  searchText: string,
  value: CardFilterValue,
): boolean {
  return (
    matchesColors(card.colorIdentity, value.colors) &&
    matchesManaValue(card.manaValue, value.manaValues, CURVE_TOP_MANA_VALUE) &&
    matchesSearchText(searchText, value.query)
  );
}

/**
 * How far the on-screen keyboard reaches up from the bottom of the layout viewport, so an overlay pinned to the
 * bottom can sit just above it (phone browsers that don't resize the page for the keyboard).
 */
function useKeyboardInset(active: boolean) {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const update = () => setInset(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop));
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      setInset(0);
    };
  }, [active]);
  return inset;
}

/**
 * The filters a card list sits under (the collection, the Assemble checklist). Controlled: the page holds every value.
 *
 * From sm up, a sticky bar: "Filters" with `leading` (Assemble's Hide found, the collection's Done editing) and
 * Images/List and Sort on the first line; the search box, the Colors and Cost buttons and `slot` (the
 * collection's Set picker) on the second. Each button opens its wheel as a popover under it.
 *
 * On phones, a floating button opens an overlay at the bottom of the screen: the same controls, the search box last
 * (it takes the focus), and each button opens its wheel in the middle of the dimmed screen. A swipe down on its top
 * bar, Enter in the search box or Back closes it; the list keeps scrolling behind it.
 *
 * `count` puts "Showing X of Y cards." with Clear filters in a strip on the page under the filters, with `countExtra`
 * (the collection's Collapse all) beside it from sm up. Without `onViewChange` the Images/List toggle is hidden (the
 * collection while editing); without `searchLabel` the search box is (Assemble, which also narrows `pips`).
 */
export function CardFilters({
  label,
  searchLabel,
  placeholder = "Search by name or what it does",
  value,
  onChange,
  count: shownCount,
  countExtra,
  filtering = hasCardFilters(value),
  onClear = () => onChange(EMPTY_CARD_FILTERS),
  sort,
  onSortChange,
  view,
  onViewChange,
  slot,
  leading,
  pips = ALL_PIPS,
  pipsTourTarget,
}: {
  /** The filters' region name, e.g. "Filter your collection". */
  label: string;
  /** The search box's name, e.g. "Search your collection by card name or what it does". Left out, there is no search box (Assemble). */
  searchLabel?: string;
  /** The search box's hint; say what it reads (a deck has no Tagger tags, so no "what it does"). */
  placeholder?: string;
  value: CardFilterValue;
  onChange: (value: CardFilterValue) => void;
  /** Cards shown and in all, with Clear filters, in a strip on the page. Left out where the page counts elsewhere (Assemble). */
  count?: { shown: number; total: number } | undefined;
  /** Beside the count from sm up (the collection's Collapse all). */
  countExtra?: ReactNode;
  /** Whether anything is filtered, the page's own filters included; defaults to the shared ones. */
  filtering?: boolean;
  /** Clears every filter, the page's own included; defaults to the shared ones. */
  onClear?: () => void;
  sort: CardSort;
  onSortChange: (sort: CardSort) => void;
  view: DeckView;
  onViewChange?: ((view: DeckView) => void) | undefined;
  slot?: ReactNode;
  /** On the title line, after "Filters" (Assemble's Hide found, the collection's Done editing). */
  leading?: ReactNode;
  /** The colour pips to show; every one by default. */
  pips?: CardFilterPips;
  /** The `data-tour` id of the Colors and Cost buttons together, for the tours (Assemble). */
  pipsTourTarget?: string;
}) {
  const { colors } = value;
  const setColors = (next: ColorFilter) => onChange({ ...value, colors: next });
  const [overlay, setOverlay] = useState(false);
  const [wheel, setWheel] = useState<"colors" | "mana" | null>(null);
  const [anchor, setAnchor] = useState<WheelAnchor | null>(null);
  const [popover, setPopover] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const hasColorFilter = colors.colors.size > 0 || colors.colorless || colors.multicolor;
  const multicolorPop = usePop(colors.multicolor);

  function openWheel(which: "colors" | "mana", at: WheelAnchor, from: HTMLElement) {
    // On a phone the keyboard goes down first, so the overlay settles at the bottom and the wheel has the middle.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    opener.current = from;
    setPopover(window.matchMedia(`(min-width: ${BAR_MIN_WIDTH_PX}px)`).matches);
    setAnchor(at);
    setWheel(which);
  }
  function closeWheel() {
    setWheel(null);
    // Back to the button that opened it, rather than dropping the focus on the page.
    opener.current?.focus({ preventScroll: true });
  }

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

  const colorSegments: WheelSegment[] = WHEEL_COLORS.filter(({ key }) => (key === "C" ? pips.colorless : pips.colors.includes(key))).map(
    ({ key, fill }) =>
      key === "C"
        ? {
            key,
            label: "Colorless",
            on: colors.colorless,
            onToggle: () => setColors({ ...colors, colorless: !colors.colorless }),
            fill,
            icon: <WheelPip symbol="C" px={WHEEL_PIP_PX} />,
          }
        : {
            key,
            label: COLOR_NAMES[key] ?? key,
            on: colors.colors.has(key),
            onToggle: () => toggleColor(key),
            fill,
            icon: <WheelPip symbol={key} px={WHEEL_PIP_PX} />,
          },
  );
  const manaSegments: WheelSegment[] = MANA_VALUES.map((mv) => {
    const top = mv === CURVE_TOP_MANA_VALUE;
    return {
      key: String(mv),
      label: top ? `Mana value ${mv} or more` : `Mana value ${mv}`,
      on: value.manaValues.has(mv),
      onToggle: () => toggleManaValue(mv),
      fill: MANA_WEDGE_FILL,
      icon: <WheelPip symbol={String(mv)} px={WHEEL_PIP_PX} plus={top} />,
    };
  });

  // The two buttons that open the wheels, each showing its picks in their round rims (the colours in the wheel's
  // order, then the multicolour pip), or its name when nothing is picked.
  const wheelButtons = (className?: string) => (
    <div data-tour={pipsTourTarget} className={cn("grid grid-cols-2 gap-2", className)}>
      <WheelButton label="Colors" empty={!hasColorFilter} onOpen={(at, from) => openWheel("colors", at, from)}>
        {colorSegments
          .filter((segment) => segment.on)
          .map((segment) => (
            <PipRim key={segment.key}>
              <WheelPip symbol={segment.key} px={BUTTON_PIP_PX} />
            </PipRim>
          ))}
        {colors.multicolor && (
          <PipRim>
            <MulticolorSymbol px={BUTTON_PIP_PX} />
          </PipRim>
        )}
      </WheelButton>
      <WheelButton label="Cost" empty={value.manaValues.size === 0} onOpen={(at, from) => openWheel("mana", at, from)}>
        {MANA_VALUES.filter((mv) => value.manaValues.has(mv)).map((mv) => (
          <PipRim key={mv}>
            <WheelPip symbol={String(mv)} px={BUTTON_PIP_PX} plus={mv === CURVE_TOP_MANA_VALUE} />
          </PipRim>
        ))}
      </WheelButton>
    </div>
  );

  const searchBox = (onEnter?: () => void, autoFocus = false) =>
    searchLabel !== undefined && (
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          value={value.query}
          onChange={(e) => onChange({ ...value, query: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !onEnter) return;
            e.preventDefault();
            e.currentTarget.blur();
            onEnter();
          }}
          // The overlay opens for typing: the keyboard comes up with it.
          autoFocus={autoFocus}
          enterKeyHint={onEnter ? "done" : undefined}
          maxLength={MAX_SEARCH_QUERY_CHARS}
          placeholder={placeholder}
          aria-label={searchLabel}
          className="pl-9 text-base sm:h-11 sm:text-sm"
        />
      </div>
    );

  const viewControls = (
    <div className="flex items-center gap-1">
      {onViewChange && <DeckViewToggle view={view} onChange={onViewChange} className="self-center" />}
      <SortMenu sort={sort} onChange={onSortChange} />
    </div>
  );

  return (
    <>
      {/* From sm up: the bar, pinned to the top while the list scrolls under it. */}
      <div role="search" aria-label={label} className="sheet sticky top-0 z-20 flex flex-col gap-3 p-4 max-sm:hidden">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="font-semibold">Filters</p>
          {leading}
          <div className="ml-auto">{viewControls}</div>
        </div>
        <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
          {searchLabel !== undefined && <div className="w-full lg:min-w-0 lg:flex-1">{searchBox()}</div>}
          {wheelButtons("w-88 shrink-0")}
          {slot}
        </div>
      </div>

      {/* The count stays on the page, under the filters: on phones they live in the overlay. */}
      {shownCount && (
        <div className="sheet flex min-h-11 flex-wrap items-center gap-x-4 px-4 max-sm:-mx-4">
          <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground tabular-nums" aria-live="polite">
            {filtering ? `Showing ${count(shownCount.shown)} of ${count(shownCount.total)} cards.` : `${count(shownCount.total)} cards.`}
            {filtering && (
              <Button type="button" variant="link" size="sm" className="h-auto p-0 max-sm:min-h-11" onClick={onClear}>
                Clear filters
              </Button>
            )}
          </p>
          {countExtra && <div className="max-sm:hidden">{countExtra}</div>}
        </div>
      )}

      <PhoneFilters
        label={label}
        icon={searchLabel !== undefined ? Search : ListFilter}
        open={overlay}
        onOpenChange={setOverlay}
        filtering={filtering}
        shrunk={wheel !== null}
        headerControls={viewControls}
      >
        <div className="flex flex-col gap-3">
          {wheelButtons()}
          {slot}
          {leading && <div className="flex flex-wrap items-center gap-x-4 gap-y-1">{leading}</div>}
          {searchBox(() => setOverlay(false), true)}
        </div>
      </PhoneFilters>

      <FilterWheel
        label="Colors"
        open={wheel === "colors"}
        onClose={closeWheel}
        anchor={anchor}
        popover={popover}
        segments={colorSegments}
        hub={
          pips.multicolor && (
            <motion.button
              {...multicolorPop}
              type="button"
              aria-pressed={colors.multicolor}
              aria-label="Multicolor: only cards with every selected color"
              onClick={() => setColors({ ...colors, multicolor: !colors.multicolor })}
              className="flex size-full items-center justify-center rounded-full transition-opacity focus-visible:outline-2 focus-visible:outline-primary"
              style={{ opacity: hubOpacity(colors.multicolor) }}
            >
              <MulticolorSymbol px={WHEEL_HUB_PIP_PX} />
            </motion.button>
          )
        }
      />
      <FilterWheel
        label="Cost"
        open={wheel === "mana"}
        onClose={closeWheel}
        anchor={anchor}
        popover={popover}
        segments={manaSegments}
        hub={
          <span aria-hidden className="text-base font-semibold text-muted-foreground">
            Cost
          </span>
        }
      />
    </>
  );
}

/**
 * Phones only: the floating filter button, and the overlay it opens at the bottom of the screen. The overlay isn't
 * modal: the list behind it keeps scrolling. A swipe down on its top bar, the close button or Back closes it; a dot on
 * the button says filters are on. `headerControls` (Images/List and Sort) sit on the title line.
 */
function PhoneFilters({
  label,
  icon: Icon,
  open,
  onOpenChange,
  filtering,
  shrunk,
  headerControls,
  children,
}: {
  label: string;
  /** The magnifier where there is a search box, else the filter mark. */
  icon: typeof Search;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filtering: boolean;
  /** A wheel is open over it: it folds back a little. */
  shrunk: boolean;
  headerControls: ReactNode;
  children: ReactNode;
}) {
  useCloseOnBack(open, () => onOpenChange(false));
  const keyboard = useKeyboardInset(open);
  const drag = useDragControls();
  const reduce = useReducedMotion();
  // Closing hands the focus back to the button, rather than dropping it on the page when the search box goes.
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) button.current?.focus();
    wasOpen.current = open;
  }, [open]);

  function onDragEnd(_: unknown, info: PanInfo) {
    if (info.offset.y > OVERLAY_DISMISS_PX || info.velocity.y > OVERLAY_DISMISS_VELOCITY_PX_S) onOpenChange(false);
  }

  // In place in the page, not portalled: keyboard and screen reader users meet the filters where the list starts.
  return (
    <div className="sm:hidden">
      {open ? (
        <motion.div
          role="search"
          aria-label={label}
          style={{ bottom: keyboard, transformOrigin: "50% 100%" }}
          className={cn("sheet fixed inset-x-0 flex max-h-[70dvh] flex-col gap-2 overflow-y-auto px-3 pb-3 shadow-lift", FLOATING_LAYER)}
          initial={reduce ? false : { y: "100%" }}
          animate={{ y: 0, scale: shrunk ? SHRUNK_OVERLAY_SCALE : 1 }}
          drag="y"
          dragControls={drag}
          dragListener={false}
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 1 }}
          onDragEnd={onDragEnd}
        >
          {/* The top bar is the handle: a swipe down on it closes the overlay. */}
          <div
            className="flex touch-none flex-col"
            // Its buttons (Images/List, Sort, close) stay plain taps; the drag starts from the bar around them.
            onPointerDown={(e) => {
              if (!(e.target instanceof Element && e.target.closest("button"))) drag.start(e);
            }}
          >
            <span aria-hidden className="mx-auto mt-2 h-1 w-10 rounded-full bg-(--brass)/50" />
            <div className="flex items-center gap-2">
              <p className="mr-auto font-semibold">Filters</p>
              {headerControls}
              <button
                type="button"
                aria-label="Close filters"
                onClick={() => onOpenChange(false)}
                className="-mr-2 flex size-11 items-center justify-center rounded-md text-primary focus-visible:outline-2 focus-visible:outline-primary"
              >
                <X aria-hidden className="size-5" />
              </button>
            </div>
          </div>
          {children}
        </motion.div>
      ) : (
        <button
          ref={button}
          type="button"
          aria-label={`${label}${filtering ? " (filtering)" : ""}`}
          onClick={() => onOpenChange(true)}
          className={cn(
            // An onyx dot with a brass glass, as the card zoom's magnifier: it floats over cards, not over paper.
            "fixed right-4 bottom-4 flex size-14 items-center justify-center rounded-full bg-(--wood-bar) text-(--wood-link) shadow-lift",
            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--wood-link)",
            FLOATING_LAYER,
          )}
        >
          <Icon aria-hidden className="size-6" />
          {filtering && (
            <span aria-hidden className="absolute top-2 right-2 size-3 rounded-full bg-(--wood-link) ring-2 ring-(--wood-bar)" />
          )}
        </button>
      )}
    </div>
  );
}

/** The round rim the pip toggles wear (`PILL_OFF`'s border), around a picked pip in a wheel's button. */
function PipRim({ children }: { children: ReactNode }) {
  return <span className="flex shrink-0 rounded-full border border-primary/45 p-0.5">{children}</span>;
}

/** A Scryfall pip at `px`, for the wheels and their buttons; `plus` marks the top mana value ("7+"). */
function WheelPip({ symbol, px, plus = false }: { symbol: string; px: number; plus?: boolean }) {
  return (
    <span className="relative flex shrink-0">
      <Image src={MANA_SYMBOL_URL(symbol)} alt="" width={px} height={px} unoptimized style={{ width: px, height: px }} />
      {plus && (
        <span aria-hidden className="absolute -top-1.5 -right-2 font-mono text-sm leading-none text-foreground">
          +
        </span>
      )}
    </span>
  );
}
