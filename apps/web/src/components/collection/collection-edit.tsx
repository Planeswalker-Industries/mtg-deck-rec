"use client";

import { useId, useRef, useState } from "react";
import { Minus, Plus, Search, Trash2 } from "lucide-react";
import type { CardSummary } from "@mtg/core/contract";
import { MAX_CARD_COPIES, MAX_SEARCH_QUERY_CHARS } from "@mtg/core/schemas";
import { FoilCard } from "@/components/cards/foil-card";
import { DealtCard } from "@/components/cards/dealt-card";
import { ZoomableCard } from "@/components/cards/card-zoom";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "cn";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import type { CollectionEditor } from "./use-collection-editor";
import type { CollectionViewItem } from "./use-collection-view";
import { SECTION_TITLE } from "@/lib/constants";

/** Typing waits this long before searching, so a word is one request rather than one per letter. */
const SEARCH_DEBOUNCE_MS = 250;
/** A name search needs this many letters. */
const MIN_NAME_CHARS = 2;
/** Results shown for a name. */
const RESULT_LIMIT = 12;

/** The cards while editing. Two across on phones: the stepper needs room for three 44 px touch targets. */
export const EDIT_GRID = "grid grid-cols-2 gap-x-2 gap-y-4 sm:grid-cols-4 lg:grid-cols-6";
export const EDIT_GRID_SIZES = "(min-width: 1024px) 160px, 30vw";

/** 44 px on phones (the touch minimum), 32 px from sm up where a pointer is precise; espresso, so it reads as pressable. */
export const STEP_BUTTON = cn(buttonVariants({ variant: "ghost", size: "icon" }), "max-sm:size-11");

/** Commit only a complete number. A temporary blank while retyping should never remove a card. */
function CopyField({ card, quantity, editor }: { card: CardSummary; quantity: number; editor: CollectionEditor }) {
  const [draft, setDraft] = useState<string | null>(null);
  /** Enter pressed on a blank box: only then is a blank an error, since mid-retyping it is just not finished yet. */
  const [blankEntered, setBlankEntered] = useState(false);
  const errorId = useId();
  const complete = draft !== null && /^\d+$/.test(draft) && Number(draft) <= MAX_CARD_COPIES;
  const invalid = draft !== null && !complete && (draft !== "" || blankEntered);
  return (
    <>
      <Input
        type="text"
        inputMode="numeric"
        enterKeyHint="done"
        autoComplete="off"
        aria-label={`${quantity} copies of ${displayName(card)}`}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        className="col-span-full px-1 text-center font-mono tabular-nums sm:h-8 sm:text-sm @min-[12.5rem]:col-span-1 sm:@min-[10.25rem]:col-span-1"
        value={draft ?? String(quantity)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          setBlankEntered(false);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setDraft(null);
            setBlankEntered(false);
          } else if (event.key === "Enter") {
            event.preventDefault();
            // A blank stays put and says a number is needed; anything else unfinished already shows its error.
            if (draft === "") setBlankEntered(true);
            else if (!invalid) event.currentTarget.blur();
          }
        }}
        onBlur={() => {
          // Leaving a blank box puts the old count back: a blank is never taken as 0.
          if (complete && Number(draft) !== quantity) editor.setQuantity(card, Number(draft));
          setDraft(null);
          setBlankEntered(false);
        }}
      />
      {invalid && (
        <span id={errorId} role="alert" className="order-last col-span-full text-sm text-destructive">
          Enter a whole number from 0 to {MAX_CARD_COPIES.toLocaleString("en-US")}.
        </span>
      )}
    </>
  );
}

/** A direct count, one-copy adjustments, and a way to take the card out entirely. At 0 it offers Add back. */
function CopyStepper({ card, quantity, editor }: { card: CardSummary; quantity: number; editor: CollectionEditor }) {
  const name = displayName(card);
  if (quantity === 0) {
    return (
      <Button
        type="button"
        size="lg"
        variant="outline"
        className="mt-auto h-11 sm:h-8"
        aria-label={`Add ${name} back`}
        onClick={() => editor.setQuantity(card, 1)}
      >
        <Plus aria-hidden className="size-4" /> Add back
      </Button>
    );
  }
  return (
    <div className="@container mt-auto">
      <div className="grid grid-cols-3 items-center justify-items-center gap-y-1 @min-[12.5rem]:grid-cols-[1fr_auto_auto_auto] sm:@min-[10.25rem]:grid-cols-[1fr_auto_auto_auto]">
        <CopyField card={card} quantity={quantity} editor={editor} />
        <button
          type="button"
          aria-label={`One fewer ${name}`}
          className={STEP_BUTTON}
          onClick={() => editor.setQuantity(card, quantity - 1)}
        >
          <Minus aria-hidden className="size-4" />
        </button>
        <button
          type="button"
          aria-label={`One more ${name}`}
          className={STEP_BUTTON}
          disabled={quantity >= MAX_CARD_COPIES}
          onClick={() => editor.setQuantity(card, quantity + 1)}
        >
          <Plus aria-hidden className="size-4" />
        </button>
        {/* Remove is red (destructive), at rest as well as on hover. */}
        <button
          type="button"
          aria-label={`Remove ${name}`}
          className={cn(STEP_BUTTON, "text-destructive hover:bg-destructive/10")}
          onClick={() => editor.setQuantity(card, 0)}
        >
          <Trash2 aria-hidden className="size-4" />
        </button>
      </div>
    </div>
  );
}

/** The collection's cards while editing: each with its copies and the controls to change them. */
export function EditableCards({ label, items, editor }: { label: string; items: CollectionViewItem[]; editor: CollectionEditor }) {
  return (
    <ul aria-label={label} className={EDIT_GRID}>
      {items.map((item) => (
        // A card taken out stays here, faded, until editing is done, so the grid never shifts under the finger.
        <li key={item.catalogCard.id} className={cn("flex min-w-0 flex-col gap-1", item.quantity === 0 && "opacity-50")}>
          <ZoomableCard card={item.card} finish={item.shown?.finish}>
            <FoilCard finish={item.shown?.finish}>
              <DealtCard card={item.card} variant="normal" alt="" sizes={EDIT_GRID_SIZES} />
            </FoilCard>
          </ZoomableCard>
          <span className="line-clamp-2 text-sm leading-tight font-semibold">
            {item.quantity === 0 && <span className="sr-only">Removed: </span>}
            {displayName(item.card)}
          </span>
          <CopyStepper card={item.catalogCard} quantity={item.quantity} editor={editor} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Adds cards by name, in any colour. A card already in the collection shows its copies with the same controls, so
 * searching is also a quick way to change a count.
 */
export function AddToCollection({ editor }: { editor: CollectionEditor }) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<CardSummary[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const request = useRef(0);

  function change(value: string) {
    setText(value);
    if (timer.current) clearTimeout(timer.current);
    const name = value.trim();
    if (name.length < MIN_NAME_CHARS) {
      request.current++;
      setResults(null);
      setMessage(null);
      return;
    }
    timer.current = setTimeout(async () => {
      const id = ++request.current;
      const r = await getApis().catalog.searchCards({ q: name, limit: RESULT_LIMIT });
      if (id !== request.current) return;
      if (r.ok) {
        setResults(r.data);
        setMessage(r.data.length === 0 ? "No card by that name." : null);
      } else {
        setResults(null);
        setMessage(r.error.message);
      }
    }, SEARCH_DEBOUNCE_MS);
  }

  return (
    <section aria-label="Add to your collection" className="flex flex-col gap-3">
      <h2 className={SECTION_TITLE}>Add cards</h2>
      <div className="relative max-w-md">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          aria-label="Card to add"
          placeholder="Card name"
          value={text}
          onChange={(e) => change(e.target.value)}
          maxLength={MAX_SEARCH_QUERY_CHARS}
          className="pl-9 text-base sm:text-sm"
        />
      </div>
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
      {results && results.length > 0 && (
        <ul aria-label="Cards to add" className="grid grid-cols-2 gap-x-2 gap-y-4 sm:grid-cols-4 lg:grid-cols-6">
          {results.map((card) => {
            const owned = editor.quantityOf(card);
            return (
              <li key={card.id} className="flex min-w-0 flex-col gap-1">
                <ZoomableCard card={card}>
                  <DealtCard card={card} variant="normal" alt="" sizes="(min-width: 1024px) 160px, 30vw" />
                </ZoomableCard>
                <span className="line-clamp-2 text-sm leading-tight font-semibold">{displayName(card)}</span>
                {owned === 0 ? (
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    className="mt-auto h-11 sm:h-8"
                    aria-label={`Add ${card.name}`}
                    onClick={() => editor.add(card)}
                  >
                    <Plus aria-hidden className="size-4" /> Add
                  </Button>
                ) : (
                  <CopyStepper card={card} quantity={owned} editor={editor} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
