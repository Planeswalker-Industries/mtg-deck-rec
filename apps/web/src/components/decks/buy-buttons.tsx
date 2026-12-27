"use client";

import type { Route } from "next";
import Link from "next/link";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { AffiliateStore } from "@mtg/core/contract";
import { knownTotal, type BuyLine, type BuyPlacement, type StoreTotal } from "@mtg/core/shop";
import { cn } from "cn";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ErrorText } from "@/components/ui/error-text";
import { cardLink, OUTBOUND, STORE_LOGOS, STORE_NAMES, storeCarts, storeProductLink, storesOn } from "@/lib/affiliate";
import { countBuyPress } from "@/lib/buy-presses";
import { useCartOffer } from "@/lib/cart-offer";
import { Tip } from "@/components/ui/tip";
import { FOCUS_RING, PHONE_HIT_AREA, SEAL_BUTTON, TEXT_LINK, TIP_TEXT } from "@/lib/constants";
import { formatAsOf, formatUsd } from "@/lib/format";
import { setAffiliatePreferred } from "@/lib/store-preference";
import { AffiliateNote } from "./affiliate-note";
import type { ShoppingCart } from "./use-shopping-cart";

/** Where the Buy button's deck went when it saved it for a signed-in player (or why it couldn't). */
export type BuySaveState =
  { status: "idle" } | { status: "saving" } | { status: "saved"; href: Route } | { status: "error"; message: string };

/** Buying from Deck stats (owner, 2026-11-18): the same cart as Finish's list, at any step of the round. */
export interface RoundBuy {
  /** The cart's lines; empty when there is nothing to buy. */
  lines: BuyLine[];
  /** Called as a cart opens: saves the deck to My Decks when the player is signed in. */
  onBuy: () => void;
  saved: BuySaveState;
}

/** `MouseEvent.button` for the wheel, which opens a link in a new tab without a click event. */
const MIDDLE_BUTTON = 1;

/** A Buy's words for one cart at a store, given the store's name and its total (null while unknown). */
export type BuyLabel = (store: string, totalUsd: number | null) => ReactNode;

/**
 * A total inside a Buy's words: a price, so DM Mono at its one weight like every other, not the label's semibold
 * (style guide, Foundations), at the label's own size.
 */
export function BuyTotal({ usd }: { usd: number }) {
  return <span className="font-mono font-normal">{formatUsd(usd)}</span>;
}

/** "Buy on Card Kingdom · $180.20", or "Buy on Mana Pool" while its total is unknown. */
const defaultLabel: BuyLabel = (store, totalUsd) =>
  totalUsd === null ? (
    `Buy on ${store}`
  ) : (
    <>
      Buy on {store} · <BuyTotal usd={totalUsd} />
    </>
  );

/** The words when the label doesn't fit the button (owner, 2026-12-20): "Buy Card Kingdom · $1,234.56". */
const shortLabel: BuyLabel = (store, totalUsd) =>
  totalUsd === null ? (
    `Buy ${store}`
  ) : (
    <>
      Buy {store} · <BuyTotal usd={totalUsd} />
    </>
  );

/** How the split Buy's label is set: the full words, the short ones, or the short ones a text size down. */
type LabelFit = "full" | "short" | "small";

/** A label that has run out of room takes a second line, breaking a word only if the word alone is too long. */
const WRAPPED = "wrap-break-word whitespace-normal text-balance";

/**
 * The split Buy's label: the full words while they fit on one line, else the short ones, else the short ones a text
 * size down (a 320 px phone), on two lines if even that doesn't fit (very large text). It is never cut off: what Buy
 * costs is on the button. A custom label or a split cart's words have no short form and wrap straight away. Invisible
 * copies of each are measured against the room the label has, again whenever the button changes size.
 */
function FitLabel({
  full,
  short,
  small,
  measureKey,
}: {
  full: ReactNode;
  short: ReactNode | null;
  small: string;
  /** Changes when the words do (the store and its total), so the label is measured again then and only then. */
  measureKey: string;
}) {
  const room = useRef<HTMLSpanElement>(null);
  const fullCopy = useRef<HTMLSpanElement>(null);
  const shortCopy = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState<LabelFit>("full");
  const hasShort = short !== null;
  useLayoutEffect(() => {
    const box = room.current;
    const longWords = fullCopy.current;
    const shortWords = shortCopy.current;
    if (!box || !longWords || !shortWords || !hasShort) return;
    // The box fills the label's room (not its own words), so it grows and shrinks with the button; sub-pixel widths, so
    // a label that just fits isn't taken for one that doesn't.
    const check = () => {
      const width = box.getBoundingClientRect().width;
      if (longWords.getBoundingClientRect().width <= width) setFit("full");
      else if (shortWords.getBoundingClientRect().width <= width) setFit("short");
      else setFit("small");
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(box);
    return () => observer.disconnect();
  }, [measureKey, hasShort]);
  return (
    <span ref={room} className="relative min-w-0 flex-auto overflow-hidden text-center">
      {/* The copies keep the button's own size, so the small setting below never changes what is measured. */}
      <span ref={fullCopy} aria-hidden className="invisible absolute top-0 left-0 whitespace-nowrap">
        {full}
      </span>
      <span ref={shortCopy} aria-hidden className="invisible absolute top-0 left-0 whitespace-nowrap">
        {short}
      </span>
      <span className={cn(fit === "small" && small, fit === "small" || !hasShort ? WRAPPED : "whitespace-nowrap")}>
        {fit === "full" || !hasShort ? full : short}
      </span>
    </span>
  );
}

/** A 44 px touch target for the compact chevron on phones, reaching right from its left edge rather than centred. */
const CHEVRON_HIT_AREA =
  "relative max-sm:after:absolute max-sm:after:top-1/2 max-sm:after:left-0 max-sm:after:h-11 max-sm:after:w-11 max-sm:after:-translate-y-1/2 max-sm:after:content-['']";

/**
 * The split Buy's parts: the seal and the solid button share one, a card's price in a grid has its own. Each half lights with a wash rather than a new fill, so the seal's brass rim (an
 * inset shadow on the shell) still shows under the pointer; the shell keeps its own colour.
 * - seal and solid: on phones the shell stands 48 px, so each half inside the border is still a 44 px target; the
 *   chevron is a fixed 44 px (a width taken from the height is unknown when the button sizes itself to its words, and
 *   cut the label 2 px short); a brass seam.
 * - compact (a card's price in a grid): the outline button's own height, a narrow chevron, an ink seam.
 * - outline (where another seal is the page's main action): the grid's outline look at the seal's touch size.
 */
const FULL_LOOK = {
  shell: "hover:bg-primary max-sm:min-h-12 max-sm:flex-auto",
  label: "px-4 max-sm:px-2.5",
  // Each half is already a 44 px target inside the 48 px shell.
  labelHit: "",
  chevronHit: "",
  half: "transition-colors hover:bg-primary-foreground/10",
  seam: "my-2 bg-brass/70",
  chevron: "w-11",
  icon: "size-5",
};
const COMPACT_LOOK = {
  shell: "hover:bg-transparent",
  label: "px-2",
  // The halves are too small to tap on a phone: the price gets a 44 px-tall area, the narrow chevron a 44 px one that
  // reaches out to the right (where a grid card has room), so the two never overlap.
  labelHit: PHONE_HIT_AREA,
  chevronHit: CHEVRON_HIT_AREA,
  half: "transition-colors hover:bg-primary/10",
  seam: "my-1 bg-primary/30",
  chevron: "w-6",
  icon: "size-3.5",
};

const OUTLINE_LOOK = {
  ...FULL_LOOK,
  shell: "bg-background/70 hover:bg-background/70 max-sm:min-h-12 max-sm:flex-auto",
  half: "transition-colors hover:bg-primary/10",
  seam: "my-2 bg-primary/30",
};

/**
 * What a store row says under its name: that its prices are on their way, or the copies it can't supply and the date
 * of its price list ("2 cards not in stock · Dec 20, 2026"). TCGplayer's date is on the cart beside Buy.
 */
function storeNote(total: StoreTotal, loading: boolean): string | null {
  if (!total.priced) return loading ? "Checking prices…" : null;
  const copies = total.missing === 1 ? "1 card" : `${total.missing} cards`;
  const lacking = total.missing === 0 ? null : total.store === "tcgplayer" ? `${copies} unpriced` : `${copies} not in stock`;
  const parts = [lacking, total.asOf ? formatAsOf(total.asOf) : null].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Buy (T102; stores, owner 2026-12-20), the one button every Buy renders through: the built page, Finish, Deck stats,
 * the save dialog and the saved deck page. It sends the cart to one store; the arrow beside it opens the stores that
 * are on, each with the cart's total there, and picking one switches Buy to it and remembers the pick (on the account
 * when signed in, in this browser otherwise). Without a pick, Buy opens on the lowest total among the stores that
 * have every card, else TCGplayer. One button per cart when a store needs several ("(1 of 2)"), nothing at all when
 * there is nothing to buy (no greyed Buy), and under it what became of the save a signed-in press makes and the
 * affiliate disclosure, so every Buy carries it (a page that says it once in its footer turns it off). Every button
 * is at least 44 px tall on phones. `seal` makes it the page's main action; `compact` is a card's price under it in a
 * grid (an outline button reading the total); `outline` is that look at full size, beside another seal; otherwise it is
 * the solid primary button. A single card goes to its
 * product page instead of a cart: TCGplayer's when the page passes `tcgplayerPage`, and Mana Pool's or Card Kingdom's
 * when the store's price list gave one (T156), else that store's deck importer with the one card. Following any of these
 * links is counted here, by placement and store (`countBuyPress`), so no page counts its own.
 */
export function BuyButtons({
  lines,
  placement,
  onBuy,
  saved = { status: "idle" },
  seal = false,
  compact = false,
  outline = false,
  single = false,
  showTotal = true,
  label,
  linkName,
  tcgplayerPage,
  disclose = true,
  align = "start",
  className,
}: {
  lines: readonly BuyLine[];
  /** Where on the site this Buy sits; its TCGplayer links carry it. A fixed word at each place, never built from data. */
  placement: BuyPlacement;
  /** Called as a cart opens; absent where Buy saves nothing (the saved deck page). */
  onBuy?: () => void;
  saved?: BuySaveState;
  seal?: boolean;
  /** A card's price under it in a grid: a small outline button whose words are the total alone. */
  compact?: boolean;
  /** Outlined at full touch size, where something else is the page's main action. */
  outline?: boolean;
  /**
   * One card, priced as every card on the site is (owner, 2026-12-20): Buy opens on the visitor's store, TCGplayer by
   * default, or the next store that lists the card. A cart instead opens on the visitor's store or the lowest total.
   */
  single?: boolean;
  /**
   * False beside a total weighed against a budget, which is TCGplayer's estimate: Buy then names its store alone, so
   * two totals never stand side by side (owner, 2026-12-25). The store list still has each store's.
   */
  showTotal?: boolean;
  /**
   * One cart's words (a split cart's buttons each say which cart they are). By default "Buy on <store> · <total>" when
   * there is a choice of stores, and "Buy on TCGplayer" when there isn't (the total sits beside it).
   */
  label?: BuyLabel;
  /** The link's accessible name, where its words alone don't say what it buys ("$0.99 for Fellwar Stone on TCGplayer"). */
  linkName?: (store: string, totalUsd: number | null) => string;
  /** TCGplayer's page for a single card (its product page, or a search), sent instead of a Mass Entry cart. */
  tcgplayerPage?: string;
  /** False where something around it carries "Support the site": a card page's Buy, and a page's footer for its grids of prices. */
  disclose?: boolean;
  /** Which side the buttons and the save line sit on. */
  align?: "start" | "end";
  className?: string;
}) {
  const { choosing, store, totals, totalUsd, prices, loading } = useCartOffer(lines, single);
  const carts = useMemo(() => {
    if (store === "tcgplayer") return tcgplayerPage ? [cardLink(tcgplayerPage, placement)] : storeCarts(store, lines, placement);
    const page = single ? prices?.find((p) => p.store === store)?.prices.find((p) => p.cardId === lines[0]?.cardId)?.url : null;
    const product = storeProductLink(store, page);
    return product ? [product] : storeCarts(store, lines, placement);
  }, [store, lines, placement, tcgplayerPage, single, prices]);
  if (lines.length === 0 || carts.length === 0) return null;

  const name = STORE_NAMES[store];
  const total = showTotal ? totalUsd : null;
  const shape = seal
    ? SEAL_BUTTON
    : compact
      ? cn(buttonVariants({ variant: "outline", size: "sm" }), "font-mono")
      : outline
        ? cn(buttonVariants({ variant: "outline", size: "lg" }), "bg-background/70")
        : cn(buttonVariants({ size: "lg" }), "lit");
  const look = compact ? COMPACT_LOOK : outline ? OUTLINE_LOOK : FULL_LOOK;
  const words = (i: number) =>
    // Split carts can't each carry the whole list.
    carts.length > 1
      ? `Buy on ${name} (${i + 1} of ${carts.length})`
      : label
        ? label(name, total)
        : defaultLabel(name, choosing ? total : null);
  // The split Buy's words when its full label doesn't fit: the default label only (a custom label and a split cart's
  // words keep themselves, on a second line where they must).
  const shortWords = carts.length > 1 || label ? null : shortLabel(name, total);
  return (
    <div
      // Capped at the room it is given, so a Buy in a box sized to its content (the save drawer, the Budget dialog, the
      // saved deck's list) can still narrow and shorten its label instead of running past the edge.
      className={cn("flex max-w-full min-w-0 flex-col gap-1", align === "end" ? "items-end" : "items-start", className)}
    >
      <div className={cn("flex max-w-full flex-wrap gap-2", align === "end" && "justify-end")}>
        {carts.map((href, i) => {
          const link = (classes: string, fit = false) => (
            <a
              key={href}
              href={href}
              {...OUTBOUND}
              onClick={() => {
                countBuyPress(placement, store);
                onBuy?.();
              }}
              onAuxClick={(e) => {
                if (e.button === MIDDLE_BUTTON) countBuyPress(placement, store);
              }}
              aria-label={linkName?.(name, total)}
              className={classes}
            >
              {fit ? (
                <FitLabel
                  full={words(i)}
                  short={shortWords}
                  small={seal ? "text-base" : "text-xs"}
                  measureKey={`${store}:${total ?? ""}:${i}`}
                />
              ) : (
                words(i)
              )}
            </a>
          );
          // With a choice of stores, the last cart's button carries the chevron: one button, a seam between the two.
          if (!choosing || i < carts.length - 1) return link(shape);
          return (
            <div
              key={href}
              // The halves light up on their own, so the shell keeps its colour under the pointer.
              // The button's own phone touch area would sit over both halves and swallow their taps: each half has its own.
              className={cn(shape, "max-w-full min-w-0 items-stretch gap-0 p-0 max-sm:after:hidden", look.shell)}
            >
              {link(
                cn("flex min-w-0 flex-auto items-center rounded-l-[inherit]", look.label, look.half, look.labelHit, FOCUS_RING),
                !compact,
              )}
              {/* The seam: a line between the label and the chevron, as the deck bar's plates are seamed. */}
              <span aria-hidden className={cn("w-px shrink-0", look.seam)} />
              <StoreMenu
                store={store}
                totals={totals}
                loading={loading}
                align={align}
                name={name}
                trigger={cn(look.chevron, look.half, look.chevronHit)}
                icon={look.icon}
              />
            </div>
          );
        })}
      </div>
      {saved.status === "saving" && (
        <p role="status" className="text-xs text-muted-foreground">
          Saving to My Decks…
        </p>
      )}
      {saved.status === "saved" && (
        <p role="status" className="text-xs text-muted-foreground">
          Saved to{" "}
          <Link href={saved.href} className={TEXT_LINK}>
            My Decks
          </Link>
        </p>
      )}
      {saved.status === "error" && <ErrorText>{`Not saved: ${saved.message}`}</ErrorText>}
      {disclose && <AffiliateNote align={align} />}
    </div>
  );
}

/**
 * Buy's chevron and the list it opens: every store that is on, each with its logo, the cart's total there and what it
 * can't supply, laid out as the commander picker lays out its list (seamed rows, a 64×44 box at the left, a bold name).
 * Picking a store switches Buy to it and remembers the pick.
 */
function StoreMenu({
  store,
  totals,
  loading,
  align,
  name,
  trigger,
  icon,
}: {
  store: AffiliateStore;
  totals: readonly StoreTotal[];
  loading: boolean;
  align: "start" | "end";
  name: string;
  /** The chevron's width and hover, for the Buy it sits on. */
  trigger: string;
  /** The chevron icon's size. */
  icon: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/*
          A fixed 44 px, near square at every height: a width taken from the height (aspect-square) is unknown when the
          button sizes itself to its words, which cut the label 2 px short on phones.
        */}
        <button
          type="button"
          aria-label={`Choose a store (buying on ${name})`}
          className={cn("flex shrink-0 items-center justify-center rounded-r-[inherit]", trigger, FOCUS_RING)}
        >
          <ChevronDown aria-hidden className={icon} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align === "end" ? "end" : "start"}
        className="w-80 max-w-[calc(100vw-2rem)] divide-y divide-seam overflow-hidden rounded-lg border border-seam p-0"
      >
        <DropdownMenuLabel className="px-3 py-2 text-xs font-normal text-muted-foreground">Buy this cart from</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          aria-label="Stores"
          value={store}
          onValueChange={(value) => setAffiliatePreferred(value as AffiliateStore)}
          className="divide-y divide-seam"
        >
          {totals.map((t) => {
            const note = storeNote(t, loading);
            const amount = knownTotal(t);
            const logo = STORE_LOGOS[t.store];
            return (
              <DropdownMenuRadioItem
                key={t.store}
                value={t.store}
                className="gap-3 rounded-none px-3 py-2 pr-9 focus:bg-primary/10 data-[state=checked]:bg-primary/10"
              >
                {logo ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a small local logo; next/image adds nothing here
                  <img
                    src={logo.src}
                    alt=""
                    className={cn(
                      "h-11 w-16 shrink-0 rounded-md object-contain p-1.5 ring-1 ring-seam",
                      // eslint-disable-next-line no-restricted-syntax -- the stores' logos are drawn for plain white
                      logo.onDark ? "bg-primary" : "bg-white",
                    )}
                  />
                ) : (
                  <span aria-hidden className="h-11 w-16 shrink-0 rounded-md bg-seam" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{STORE_NAMES[t.store]}</span>
                  {note && <span className="block truncate text-xs text-muted-foreground">{note}</span>}
                </span>
                {/* A store whose prices aren't known (no sync yet) shows a dash where its total goes (owner, 2026-12-20). */}
                <span className="font-mono">{amount !== null ? formatUsd(amount) : "—"}</span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Whether a default-label Buy for this cart carries its total: there is a choice of stores, and one cart holds it all. */
function buyShowsTotal({ store, buyLines, totalUsd }: ShoppingCart, placement: BuyPlacement): boolean {
  return totalUsd !== null && storesOn().length > 1 && storeCarts(store, buyLines, placement).length === 1;
}

/**
 * What there is to buy, with its small print behind it: one dotted underline that opens every note there is, a line each.
 * With none it is plain text.
 */
export function BuyCount({ notes, children }: { notes: readonly (string | false | null | undefined)[]; children: ReactNode }) {
  const said = notes.filter((note): note is string => Boolean(note));
  if (said.length === 0) return children;
  return (
    <Tip
      content={said.map((note) => (
        <span key={note} className="block">
          {note}
        </span>
      ))}
      className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm text-left")}
    >
      {children}
    </Tip>
  );
}

/**
 * The cart's total in one line, beside or above its Buy (T102): "12 cards to buy, $54.20 (Nov 16, 2026)", the same
 * number every other surface shows, written as they write it (no "~": it reads as a minus in DM Mono). Nothing renders
 * when there is nothing to buy, or while the collection is checked. `besideBuy`: where a default-label Buy for the same
 * cart sits under it, a total that button shows isn't said twice (owner, 2026-12-26): "12 cards to buy". The prices' date
 * and `note` (what the count leaves out) open from the count (`BuyCount`), never as a line. `counted`: the heading over it has the count and the lines carry their prices' dates, so then only what
 * the total leaves out is said ("2 not in stock"). `as` and `id`: where the line is itself the list's heading.
 */
export function CartTotal({
  cart,
  besideBuy,
  counted = false,
  note,
  className,
  as: Tag = "p",
  id,
}: {
  cart: ShoppingCart;
  besideBuy?: BuyPlacement;
  counted?: boolean;
  /** What the count leaves out, in its tip. */
  note?: string | undefined;
  className?: string;
  as?: "p" | "h2";
  id?: string;
}) {
  const { list, lacking } = cart;
  if (!list || list.count === 0) return null;
  const onButton = besideBuy !== undefined && buyShowsTotal(cart, besideBuy);
  if (onButton && counted) return lacking && <p className={cn("text-sm text-muted-foreground", className)}>{lacking}</p>;
  return (
    <Tag id={id} className={cn("text-sm", className)}>
      <BuyCount notes={[cart.asOf && `Prices from ${formatAsOf(cart.asOf)}.`, note]}>
        {list.count.toLocaleString("en-US")} {list.count === 1 ? "card" : "cards"} to buy
        {cart.totalUsd !== null && !onButton && (
          <>
            , <span className="font-mono">{formatUsd(cart.totalUsd)}</span>
          </>
        )}
      </BuyCount>
      {lacking && <span className="text-muted-foreground"> · {lacking}</span>}
    </Tag>
  );
}
