"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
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
import { MAX_CODE_SEARCH_CHARS } from "@mtg/core/search";
import { cn } from "cn";
import {
  BUTTON_PIP_PX,
  FilterWheel,
  hubOpacity,
  MANA_WEDGE_FILL,
  PipRim,
  usePop,
  useWheelState,
  WHEEL_COLORS,
  WHEEL_PIP_PX,
  WheelButton,
  WheelPip,
  type WheelSegment,
} from "@/components/cards/filter-wheel";
import { MulticolorSymbol } from "@/components/cards/mana-pip-toggle";
import { COLOR_NAMES } from "@/components/deck/color-identity";
import { DeckViewToggle, SortMenu, type DeckView } from "@/components/decks/deck-view";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCloseOnBack } from "@/lib/close-on-back";
import { Sheet } from "@/components/ui/sheet";
import { SearchCodesButton } from "@/components/search/search-codes";
import { FOCUS_RING, FOCUS_RING_ON_DARK } from "@/lib/constants";

/** One pip per mana value from 0 to the curve's top, which also takes everything above it. */
const MANA_VALUES = Array.from({ length: CURVE_TOP_MANA_VALUE + 1 }, (_, mv) => mv);
/** The floating filter button and its overlay sit over the page but under dialogs and the card zoom. */
const FLOATING_LAYER = "z-40";
const count = (n: number) => n.toLocaleString("en-US");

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

/** A card needs at least this many colours for the Multicolor pip to find it. */
const MULTICOLOR_MIN_COLORS = 2;

/** Only the colour pips a deck's cards use: its colours, Colorless if it has colourless cards, Multicolor if any. */
export function deckPips(cards: readonly { colorIdentity: ColorIdentity }[]): CardFilterPips {
  return {
    colors: MANA_COLORS.filter((color) => cards.some((card) => card.colorIdentity.includes(color))),
    colorless: cards.some((card) => card.colorIdentity === ""),
    multicolor: cards.some((card) => card.colorIdentity.length >= MULTICOLOR_MIN_COLORS),
  };
}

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
 * `count` puts "Showing X of Y cards." with Clear filters in a strip on the page under the filters while anything is
 * filtered, with `countExtra` (the collection's Collapse all) beside it from sm up. Without `onViewChange` the Images/List toggle is hidden (the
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
  phoneTourTarget,
  tools,
  codes = false,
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
  count?: { shown: number; total: number; details?: ReactNode } | undefined;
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
  /** The `data-tour` id of the phones' floating filter button (Assemble). */
  phoneTourTarget?: string;
  /** From sm up, at the start of the bar (a saved deck's export icons); the page shows them itself on phones. */
  tools?: ReactNode;
  /** The search box takes search codes (the collection): a (?) in it lists them. */
  codes?: boolean;
}) {
  const [overlay, setOverlay] = useState(false);
  const [wheelOpen, setWheelOpen] = useState(false);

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
          maxLength={codes ? MAX_CODE_SEARCH_CHARS : MAX_SEARCH_QUERY_CHARS}
          placeholder={placeholder}
          aria-label={searchLabel}
          className={cn("pl-9 text-base sm:h-11 sm:text-sm", codes && "pr-10")}
        />
        {codes && (
          <SearchCodesButton
            onPick={(code) => onChange({ ...value, query: code })}
            className="absolute top-1/2 right-1.5 -translate-y-1/2"
          />
        )}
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
      {/*
        From sm up: the bar, pinned to the top while the list scrolls under it. With `tools` (a saved deck's export
        icons) and no search box it is one row: the tools, Colors and Cost in the middle, Images/List and Sort.
      */}
      {tools !== undefined && searchLabel === undefined ? (
        <Sheet
          as="div"
          padding="bar"
          role="search"
          aria-label={label}
          // The tools and the view controls keep their width; Colors and Cost take the middle, up to 22rem, and give way
          // first on a tablet, so Copy and Export never stack.
          // In the book it is the built deck's own bar: its name on the left, everything else on the right, Colors and Cost
          // on a row of their own where the page is narrow.
          className="sticky top-0 z-20 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 max-sm:hidden lg:stuck-watch lg:first:mt-4 lg:flex lg:flex-wrap lg:gap-2"
        >
          <span aria-hidden className="stuck-ground max-lg:hidden" />
          <div className="flex items-center gap-x-4 lg:flex-1 lg:gap-x-2">
            {tools}
            {leading}
          </div>
          <FilterWheels
            value={value}
            onChange={onChange}
            pips={pips}
            className="mx-auto w-full max-w-88 lg:order-last lg:max-w-none xl:order-none xl:w-60"
          />
          <div className="justify-self-end">{viewControls}</div>
          <span aria-hidden className="w-full border-b border-seam max-lg:hidden lg:order-last" />
        </Sheet>
      ) : (
        <Sheet as="div" role="search" aria-label={label} className="sticky top-0 z-20 flex flex-col gap-3 max-sm:hidden">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {tools}
            <p className="font-semibold">Filters</p>
            {leading}
            <div className="ml-auto">{viewControls}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
            {searchLabel !== undefined && <div className="w-full lg:min-w-0 lg:flex-1">{searchBox()}</div>}
            <FilterWheels value={value} onChange={onChange} pips={pips} className="w-88 shrink-0" />
            {slot}
          </div>
        </Sheet>
      )}

      {/*
        While anything is filtered, the count and Clear filters, on the page under the filters (on phones they live in
        the overlay). From sm up `countExtra` (Collapse all) keeps the strip there when nothing is filtered too.
      */}
      {shownCount && (filtering || countExtra) && (
        <Sheet as="div" padding="bar" className={cn("flex min-h-11 flex-wrap items-center gap-x-4", !filtering && "max-sm:hidden")}>
          {filtering && (
            <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground tabular-nums" aria-live="polite">
              <span className="flex flex-wrap gap-x-3 max-sm:flex-col">
                <span>
                  Showing {count(shownCount.shown)} of {count(shownCount.total)} cards.
                </span>
                {shownCount.details}
              </span>
              <Button type="button" variant="link" size="sm" className="h-auto p-0 max-sm:min-h-11" onClick={onClear}>
                Clear filters
              </Button>
            </p>
          )}
          {countExtra && <div className="max-sm:hidden">{countExtra}</div>}
        </Sheet>
      )}

      <PhoneFilters
        label={label}
        icon={searchLabel !== undefined ? Search : ListFilter}
        open={overlay}
        onOpenChange={setOverlay}
        filtering={filtering}
        shrunk={wheelOpen}
        headerControls={viewControls}
        tourTarget={phoneTourTarget}
      >
        <div className="flex flex-col gap-3">
          <FilterWheels value={value} onChange={onChange} pips={pips} onOpenChange={setWheelOpen} />
          {slot}
          {leading && <div className="flex flex-wrap items-center gap-x-4 gap-y-1">{leading}</div>}
          {searchBox(() => setOverlay(false), true)}
        </div>
      </PhoneFilters>
    </>
  );
}

/**
 * The Colors and Cost buttons and the wheels they open, on the shared filter value: the collection's and Assemble's
 * filters, the build view's list, the deckbuilder's search (`colors={false}`: the commander already fixes the colours).
 * Each button shows its picks as rimmed pips, or its name. `onOpenChange` says when a wheel opens or closes.
 */
export function FilterWheels({
  value,
  onChange,
  pips = ALL_PIPS,
  colors: showColors = true,
  onOpenChange,
  centred = false,
  className,
}: {
  value: CardFilterValue;
  onChange: (value: CardFilterValue) => void;
  pips?: CardFilterPips;
  colors?: boolean;
  /** The wheels open around their buttons, as a true radial menu (the deckbuilder's search). */
  centred?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const { colors } = value;
  const setColors = (next: ColorFilter) => onChange({ ...value, colors: next });
  const { wheel, anchor, popover, openWheel, closeWheel } = useWheelState<"colors" | "mana">();
  const hasColorFilter = colors.colors.size > 0 || colors.colorless || colors.multicolor;
  const multicolorPop = usePop(colors.multicolor);

  const onOpen = (which: "colors" | "mana") => (at: Parameters<typeof openWheel>[1], from: HTMLElement) => {
    openWheel(which, at, from);
    onOpenChange?.(true);
  };
  function onClose() {
    closeWheel();
    onOpenChange?.(false);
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

  return (
    <div className={cn("grid gap-2", showColors ? "grid-cols-2" : "grid-cols-1", className)}>
      {showColors && (
        <WheelButton label="Colors" empty={!hasColorFilter} onOpen={onOpen("colors")}>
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
      )}
      <WheelButton label="Cost" empty={value.manaValues.size === 0} onOpen={onOpen("mana")}>
        {MANA_VALUES.filter((mv) => value.manaValues.has(mv)).map((mv) => (
          <PipRim key={mv}>
            <WheelPip symbol={String(mv)} px={BUTTON_PIP_PX} plus={mv === CURVE_TOP_MANA_VALUE} />
          </PipRim>
        ))}
      </WheelButton>
      <FilterWheel
        label="Colors"
        open={wheel === "colors"}
        onClose={onClose}
        anchor={anchor}
        popover={popover}
        centredOnButton={centred}
        segments={colorSegments}
        hub={
          pips.multicolor && (
            <motion.button
              {...multicolorPop}
              type="button"
              aria-pressed={colors.multicolor}
              aria-label="Multicolor: only cards with every selected color"
              onClick={() => setColors({ ...colors, multicolor: !colors.multicolor })}
              className={`${FOCUS_RING} flex size-full items-center justify-center rounded-full transition-opacity`}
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
        onClose={onClose}
        anchor={anchor}
        popover={popover}
        centredOnButton={centred}
        segments={manaSegments}
        hub={
          <span aria-hidden className="text-base font-semibold text-muted-foreground">
            Cost
          </span>
        }
      />
    </div>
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
  tourTarget,
  children,
}: {
  label: string;
  /** The floating button's `data-tour` id: on phones the tours light it in the filters' place. */
  tourTarget?: string | undefined;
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
    // No box of its own: what it holds floats, and an empty one would add a gap to the page's stack.
    <div className="contents sm:hidden">
      {open ? (
        <Sheet
          as={motion.div}
          padding="none"
          inset
          role="search"
          aria-label={label}
          style={{ bottom: keyboard, transformOrigin: "50% 100%" }}
          className={cn("fixed inset-x-0 flex max-h-[70dvh] flex-col gap-2 overflow-y-auto px-4 pb-4 shadow-lift", FLOATING_LAYER)}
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
                className={cn(buttonVariants({ variant: "ghost", size: "icon-xl" }), "-mr-2")}
              >
                <X aria-hidden className="size-5" />
              </button>
            </div>
          </div>
          {children}
        </Sheet>
      ) : (
        <button
          ref={button}
          type="button"
          data-tour={tourTarget}
          aria-label={`${label}${filtering ? " (filtering)" : ""}`}
          onClick={() => onOpenChange(true)}
          className={cn(
            // An onyx dot with a brass glass, as the card zoom's magnifier: it floats over cards, not over paper.
            "fixed right-4 bottom-4 flex size-14 items-center justify-center rounded-full bg-(--wood-bar) text-(--wood-link) shadow-lift",
            FOCUS_RING_ON_DARK,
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
