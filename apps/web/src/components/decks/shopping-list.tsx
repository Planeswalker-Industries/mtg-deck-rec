"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
import type { CardId } from "@mtg/core/contract";
import { cn } from "cn";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Toast, ToastRegion } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { PriceTag } from "@/components/cards/buy-price";
import { CardPlate } from "@/components/cards/card-plate";
import { displayName } from "@/lib/cards";
import { ACTION_STACK, BOOK_BUY, BOOK_PLATE_COLUMNS, REMOVE_ARM_MS, SHOPPING_UNDO_MS, SECTION_TITLE, FOCUS_RING } from "@/lib/constants";
import { cardCategoryLabel } from "@/lib/labels";
import type { BuyPlacement } from "@mtg/core/shop";
import { BuyButtons, CartTotal, type BuySaveState } from "./buy-buttons";
import type { CartScope, ShoppingCart } from "./use-shopping-cart";

/** A phone (or any touch screen) gets the two-tap remove; a mouse gets one click. */
const COARSE_POINTER_QUERY = "(pointer: coarse)";

const SCOPES: { value: CartScope; label: string }[] = [
  { value: "round", label: "This round's cards" },
  { value: "deck", label: "Whole deck" },
];

function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    const query = window.matchMedia(COARSE_POINTER_QUERY);
    const update = () => setCoarse(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return coarse;
}

/**
 * A line's remove button. On a touch screen it sits muted; the first tap arms it (red), a second removes, and a tap
 * elsewhere or `REMOVE_ARM_MS` disarms it. With a mouse it turns red on hover or focus and one click removes.
 */
function RemoveButton({ name, coarse, onRemove }: { name: string; coarse: boolean; onRemove: () => void }) {
  const [armed, setArmed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), REMOVE_ARM_MS);
    const away = (e: PointerEvent) => {
      if (!button.current?.contains(e.target as Node)) setArmed(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", away, true);
    };
  }, [armed]);

  return (
    <button
      ref={button}
      type="button"
      aria-label={armed ? `Remove ${name}, tap again to confirm` : `Remove ${name}`}
      title={`Remove ${name}`}
      onClick={() => {
        if (coarse && !armed) return setArmed(true);
        setArmed(false);
        onRemove();
      }}
      className={cn(
        "relative flex size-8 items-center justify-center rounded-full transition-colors duration-180 ease-table",
        // 44 px to a thumb without making the row taller.
        "after:absolute after:-inset-1.5 after:content-['']",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-destructive",
        armed
          ? "bg-destructive/15 text-destructive"
          : "text-muted-foreground hover:bg-destructive/15 hover:text-destructive focus-visible:text-destructive",
      )}
    >
      <X aria-hidden className="size-4" />
    </button>
  );
}

/** Up to this many cards, the book's "To buy" opens by itself, without its types' headings: two rows of plates. */
const OPEN_LINES_MAX = 4;

/**
 * The cards a deck still needs, grouped by type, to buy on TCGplayer (T090). Both pages that show it already offer
 * Copy decklist at the top, so the list has no copy button of its own (owner, 2026-11-15). It renders the deck's `cart`
 * (`useShoppingCart`), which the page owns so its other totals follow this list: with a collection the lines are the
 * copies it doesn't supply; without one, the cart's scope toggle offers this round's cards or the whole deck. Removing a
 * line is for this view only (Undo brings it back) and never touches the collection.
 *
 * Either way the total and Buy lead the lines. `folded` (the saved deck page) makes the count the heading and keeps the
 * lines behind a disclosure, so buying fits in the first viewport.
 */
export function ShoppingList({
  title = "Shopping list",
  cart,
  pinActions = false,
  headingLevel = 3,
  folded = false,
  part,
  note,
  footnote,
  partnerAction,
  onBuy,
  saved,
  buy,
  foldAt,
  invitation,
}: {
  title?: string;
  /** The title's heading level: 3 inside Finish, 2 where the list is one of the page's own sections. */
  headingLevel?: 2 | 3;
  /** The deck's cart: its lines, scope and removals, shared with the page's other totals. */
  cart: ShoppingCart;
  /** Keep Buy and the price note at the top of a scrolling container (Finish's aside from xl). */
  pinActions?: boolean;
  /** Count, total and Buy first; the lines behind "Show the N cards", closed at first. */
  folded?: boolean;
  /** Folded, in the book: `lead` holds what is left to do and Buy (its lines fold under it on a phone only), `lines` the cards alone. */
  part?: "lead" | "lines";
  /** Folded: a short line under the count, on what it leaves out. */
  note?: string | undefined;
  /** Folded: a quiet line after Buy. */
  footnote?: ReactNode;
  /**
   * Folded: the partner action after Buy (the saved deck page's Assemble), drawn by the caller. `alone` while there
   * is nothing to buy: it is then the sheet's only action and takes the seal.
   */
  partnerAction?: (alone: boolean) => ReactNode;
  /** Called as a cart opens: Finish saves the deck to My Decks for a signed-in player, as every Buy does. */
  onBuy?: () => void;
  /** What became of that save. */
  saved?: BuySaveState;
  /** Where this list's Buy sits. */
  buy: BuyPlacement;
  /** Said of an empty cart instead of why it is empty, where the page is offering cards for it (Finish's Upgrades). */
  invitation?: string | undefined;
  /** From this many cards, open on the first group with "Show all" (Finish, where the Decklist repeats a long list). */
  foldAt?: number;
}) {
  const coarse = useCoarsePointer();
  const { list, buyLines, scope, setScope, scopeToggle, removed } = cart;
  const [undoShown, setUndoShown] = useState(false);
  // On the book's right page a short list needs no press to see.
  const [linesOpen, setLinesOpen] = useState(part === "lines" && (cart.list?.count ?? 0) <= OPEN_LINES_MAX);
  /** Decided as the list first shows, so removing a card never regroups the rest. */
  const [short] = useState(linesOpen);
  const [showAll, setShowAll] = useState(false);
  const headingId = useId();
  const linesId = useId();

  useEffect(() => {
    if (!undoShown) return;
    const timer = window.setTimeout(() => setUndoShown(false), SHOPPING_UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undoShown, removed]);

  const Title = headingLevel === 2 ? "h2" : "h3";
  const GroupTitle = headingLevel === 2 ? "h3" : "h4";

  if (list === null) {
    return (
      <section aria-label={title} className="flex flex-col gap-2">
        <Title className={`${SECTION_TITLE} w-fit`}>{title}</Title>
        <p role="status" className="text-sm text-muted-foreground">
          Checking your collection…
        </p>
      </section>
    );
  }

  const lastRemoved = cart.lastRemoved;
  const remove = (id: CardId) => {
    cart.remove(id);
    setUndoShown(true);
  };
  const undo = () => {
    cart.undo();
    setUndoShown(false);
  };

  const cardsWord = list.count === 1 ? "card" : "cards";
  const emptyText =
    removed.length > 0
      ? "You removed every card."
      : cart.fromCollection
        ? (invitation ?? (folded ? "You own every card in this deck." : "Your collection has every card."))
        : scopeToggle && scope === "round"
          ? "This round put in no cards to buy."
          : "Nothing to buy.";

  // A long list opens on its first group; "Show all" brings the rest.
  const cut = !folded && !showAll && foldAt !== undefined && list.count >= foldAt && list.groups.length > 1;
  const shownGroups = cut ? list.groups.slice(0, 1) : list.groups;

  const line = ({ card, quantity }: (typeof list.groups)[number]["lines"][number]) => (
    <CardPlate
      key={card.id}
      card={card}
      quantity={quantity}
      showCost={false}
      onSwipeAway={() => remove(card.id)}
      trailing={
        <>
          <PriceTag
            price={card.price}
            cardId={card.id}
            store={cart.store}
            className="mx-1 text-xs whitespace-nowrap text-muted-foreground"
          />
          <RemoveButton name={displayName(card)} coarse={coarse} onRemove={() => remove(card.id)} />
        </>
      }
    />
  );

  /** One type's heading and its cards. */
  const groupLines = (group: (typeof list.groups)[number]) => (
    <>
      <GroupTitle className="mb-2 text-sm font-semibold text-muted-foreground">
        {cardCategoryLabel[group.category]} <span className="font-mono font-normal">{group.lines.reduce((n, l) => n + l.quantity, 0)}</span>
      </GroupTitle>
      <ul
        aria-label={`${cardCategoryLabel[group.category]} to buy`}
        className={cn("flex flex-col gap-1.5", folded && part !== "lines" && "lg:max-h-96 lg:overflow-y-auto lg:pr-1 lg:*:shrink-0")}
      >
        {group.lines.map(line)}
      </ul>
    </>
  );

  /*
   * Folded (the saved deck page): from lg the groups are narrow columns side by side, scrolling sideways, each scrolling
   * down on its own, so the list fills the sheet's width (owner, 2026-11-21). Only with a mouse: on a touch screen a
   * sideways drag on a plate removes the card there, so the row stays one column on phones and tablets alike.
   */
  const lines = (
    <div
      className={
        folded
          ? "flex flex-col gap-4 lg:pointer-fine:flex-row lg:pointer-fine:items-start lg:pointer-fine:overflow-x-auto lg:pointer-fine:pb-2"
          : "columns-1 gap-6 @xl:columns-2"
      }
    >
      {shownGroups.map((group) => (
        <section
          key={group.category}
          aria-label={cardCategoryLabel[group.category]}
          className={folded ? "lg:pointer-fine:w-64 lg:pointer-fine:shrink-0" : "mb-4 break-inside-avoid"}
        >
          {groupLines(group)}
        </section>
      ))}
    </div>
  );

  /*
    A toast over the page, above the docked Deck stats footer, so it shows wherever in a long list the line was. In a
    portal: this section is a size container, which would otherwise be the toast's containing block.
  */
  const toast = (
    <ToastRegion className="bottom-[calc(var(--deck-stats-dock,0px)+1rem)]">
      {undoShown && lastRemoved && (
        <Toast
          action={
            <Button type="button" variant="ghost" size="lg" onClick={undo} className="-my-1 shrink-0 font-semibold">
              Undo
            </Button>
          }
        >
          <span className="block truncate">Removed {displayName(lastRemoved.card)}.</span>
        </Toast>
      )}
    </ToastRegion>
  );

  if (part === "lines") {
    return (
      <section aria-labelledby={headingId} className="flex flex-col gap-3">
        <button
          type="button"
          aria-expanded={linesOpen}
          aria-controls={linesId}
          onClick={() => setLinesOpen((o) => !o)}
          className={`${FOCUS_RING} flex min-h-11 w-full items-center justify-between gap-3 rounded-md`}
        >
          <Title id={headingId} className={SECTION_TITLE}>
            To buy <span className="font-mono text-base font-normal text-muted-foreground">{list.count}</span>
          </Title>
          <ChevronDown aria-hidden className={cn("size-5 text-primary transition-transform", linesOpen && "rotate-180")} />
        </button>
        <div id={linesId} className={cn("border-t border-seam pt-4", !linesOpen && "hidden")}>
          {short ? (
            <ul aria-label="Cards to buy" className={BOOK_PLATE_COLUMNS}>
              {list.groups.flatMap((group) => group.lines.map(line))}
            </ul>
          ) : (
            <div className="columns-2 gap-1.5">
              {list.groups.map((group) => (
                <div key={group.category} className="mb-4 break-inside-avoid-column">
                  {groupLines(group)}
                </div>
              ))}
            </div>
          )}
        </div>
        {toast}
      </section>
    );
  }

  if (folded) {
    return (
      <section
        aria-labelledby={headingId}
        // On a tablet what is left to do stands beside the ways to do it, as on the built deck.
        className={cn("flex flex-col gap-3", part === "lead" && list.count > 0 && "sm:max-lg:grid sm:max-lg:grid-cols-2 sm:max-lg:gap-x-8")}
      >
        <div className="flex flex-col gap-1">
          {list.count > 0 ? (
            // The count is the heading: what is left to do. A total Buy shows isn't said twice; its date stays.
            <CartTotal
              as="h2"
              id={headingId}
              cart={cart}
              besideBuy={buy}
              className={cn(SECTION_TITLE, "[&_.text-xs]:font-sans [&_.text-xs]:font-normal [&_.text-xs]:tracking-normal")}
            />
          ) : (
            <Title id={headingId} className={`${SECTION_TITLE} w-fit`}>
              {title}
            </Title>
          )}
          <p className="text-sm text-muted-foreground empty:hidden">{list.count === 0 ? emptyText : note}</p>
        </div>
        {/* Nothing to buy: no Buy button at all, so nothing reads as broken; the partner action takes the seal. */}
        {list.count === 0 && partnerAction && <div className={ACTION_STACK}>{partnerAction(true)}</div>}
        {list.count > 0 && (
          <>
            <div className="flex flex-col gap-3 sm:max-lg:col-start-2 sm:max-lg:row-span-2 sm:max-lg:row-start-1">
              {/* The page's seal, its column's width. */}
              <BuyButtons
                placement={buy}
                lines={buyLines}
                seal
                className={cn("max-lg:items-stretch max-lg:[&_a]:flex-1 max-lg:[&>div>*]:flex-1", part === "lead" && BOOK_BUY)}
              />
              {partnerAction && (
                <div className={cn(ACTION_STACK, part === "lead" && "sm:flex-col sm:items-stretch")}>{partnerAction(false)}</div>
              )}
            </div>
            {footnote}
            <div className="sm:max-lg:col-span-2">
              <button
                type="button"
                aria-expanded={linesOpen}
                aria-controls={linesId}
                onClick={() => setLinesOpen((o) => !o)}
                // From lg the lines always show, as columns; the toggle is for phones.
                className={`${FOCUS_RING} flex min-h-11 items-center gap-2 rounded-md text-sm text-primary lg:hidden`}
              >
                <ChevronDown aria-hidden className={cn("size-4 transition-transform", !linesOpen && "-rotate-90")} />
                {linesOpen ? `Hide the ${list.count} ${cardsWord}` : `Show the ${list.count} ${cardsWord}`}
              </button>
              <div
                id={linesId}
                className={cn("mt-2", !linesOpen && (part === "lead" ? "hidden" : "hidden lg:block"), part === "lead" && "lg:hidden")}
              >
                {lines}
              </div>
            </div>
          </>
        )}
        {toast}
      </section>
    );
  }

  // With nothing to buy there is nothing to keep in view: no empty sticky band.
  const actions = buyLines.length > 0 && list.count > 0 && (
    // In Finish's aside (a scroll box from xl) Buy stays in view at its top while the lines scroll under it.
    <div className={cn("flex flex-col gap-3", pinActions && "xl:sticky xl:top-0 xl:z-10 xl:paper-ground xl:pt-1 xl:pb-2")}>
      {/* The page's seal wherever the list is (T102). The total over it says what it can't supply. */}
      <CartTotal cart={cart} besideBuy={buy} counted />
      <BuyButtons
        placement={buy}
        lines={buyLines}
        onBuy={onBuy}
        saved={saved}
        seal
        className="w-full items-stretch [&>div>*]:flex-1 [&_a]:flex-1"
      />
    </div>
  );

  return (
    // A container: one column in Finish's aside, two where the list has the page's width.
    <section aria-labelledby={headingId} className="@container flex flex-col gap-3">
      {/* The scope toggle on the title's line, at its right (owner, 2026-12-10); it wraps under where the line is short. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <Title id={headingId} className={`${SECTION_TITLE} w-fit`}>
          {title} <span className="font-mono text-base font-normal text-muted-foreground">{list.count}</span>
        </Title>
        {scopeToggle && <SegmentedControl label="Cards to list" options={SCOPES} value={scope} onChange={setScope} />}
      </div>

      {/* The total and Buy at the top, as on the saved deck page (owner, 2026-11-18): the lines can run long. */}
      {actions}

      {list.count === 0 ? <p className="text-sm text-muted-foreground">{emptyText}</p> : lines}
      {cut && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className={`${FOCUS_RING} flex min-h-11 w-fit items-center gap-2 rounded-md text-sm text-primary`}
        >
          <ChevronDown aria-hidden className="size-4" />
          Show all {list.count} {cardsWord}
        </button>
      )}

      {toast}
    </section>
  );
}
