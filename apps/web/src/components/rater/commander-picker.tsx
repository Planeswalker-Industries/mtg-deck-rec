"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import type { CardSummary, OwnershipInput } from "@mtg/core/contract";
import { MAX_SEARCH_QUERY_CHARS } from "@mtg/core/schemas";
import { cn } from "cn";
import { ColorIdentity } from "@/components/deck/color-identity";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";

/** Wait this long after the last keystroke before searching. */
const SEARCH_DELAY_MS = 180;
/** Results listed at once: enough to scan without scrolling past the box on a phone. */
const SEARCH_LIMIT = 8;
/** Every color: the search takes an empty name only with a filter, and this one leaves nothing out. */
const ANY_COLOR = "WUBRG";

/**
 * Finds a commander by name as the player types: a combobox with arrow keys and Enter, each result shown with its art.
 * `autoFocus` puts the cursor in the box on mount, for a page where picking a commander is the only thing to do.
 * `ownedOnly` limits the results to commanders the collection holds, and lists them on focus before a letter is typed;
 * `none` then answers a name that finds none of them. `partnerFor` makes it the second commander's field: only cards
 * that pair legally with that one, all of them listed on focus before a letter is typed.
 */
export function CommanderPicker({
  onPick,
  autoFocus = false,
  ownedOnly,
  partnerFor,
  none,
  label = "Commander",
  placeholder = "Search commanders…",
}: {
  onPick: (card: CardSummary) => void;
  autoFocus?: boolean;
  ownedOnly?: OwnershipInput | undefined;
  partnerFor?: CardSummary | undefined;
  /** What to show in place of the hint when `ownedOnly` finds nothing for the name typed (empty: none owned at all). */
  none?: ((query: string) => ReactNode) | undefined;
  label?: string;
  placeholder?: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CardSummary[]>([]);
  const [status, setStatus] = useState<"idle" | "searching" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const request = useRef(0);
  /** Whether a search has answered yet, so a partner field doesn't say "none" before it has asked. */
  const [searched, setSearched] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  /** The collection's commanders are listed with no name typed, most played first. */
  const browses = ownedOnly !== undefined && partnerFor === undefined;

  function search(value: string) {
    setQuery(value);
    window.clearTimeout(timer.current);
    const current = ++request.current;
    const q = value.trim();
    // A partner field and a collection's list their matches with no name typed; any other search needs two letters.
    const all = q === "" && browses;
    if (q.length < 2 && !partnerFor && !all) {
      setResults([]);
      setStatus("idle");
      return;
    }
    setStatus("searching");
    timer.current = window.setTimeout(() => {
      void getApis()
        .catalog.searchCards({
          q,
          commanderEligible: true,
          limit: SEARCH_LIMIT,
          ...(ownedOnly ? { ownedOnly } : {}),
          ...(partnerFor ? { partnerFor: partnerFor.id } : {}),
          ...(all ? { colorIdentity: ANY_COLOR } : {}),
        })
        .then((r) => {
          if (current !== request.current) return;
          setSearched(true);
          if (r.ok) {
            setResults(r.data);
            setActive(0);
            setStatus("idle");
          } else {
            setResults([]);
            setError(r.error.message);
            setStatus("error");
          }
        });
    }, SEARCH_DELAY_MS);
  }

  // A change between owned and every commander searches the same name again.
  const ownedKey = ownedOnly ? ownedOnly.kind : "any";
  const searchedWith = useRef(ownedKey);
  useEffect(() => {
    if (searchedWith.current === ownedKey) return;
    searchedWith.current = ownedKey;
    // An empty box that isn't being used doesn't open a list over the rest of the form.
    if (query === "" && browses && document.activeElement !== input.current) return;
    search(query);
    // Only the ownership change triggers this; `search` reads the latest query itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownedKey]);

  const listId = `${id}-results`;
  const open = results.length > 0;
  const q = query.trim();
  const missing = none !== undefined && status === "idle" && searched && !open && (q.length >= 2 || (q === "" && browses));
  const hint =
    status === "searching"
      ? "Searching…"
      : status === "error"
        ? error
        : status === "idle" && searched && results.length === 0 && (partnerFor || q.length >= 2) && !missing
          ? q === ""
            ? "None to pick from."
            : "No commanders match that name."
          : "";

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${id}-input`} className="text-base font-semibold">
        {label}
      </Label>
      <Input
        ref={input}
        id={`${id}-input`}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${id}-option-${active}` : undefined}
        value={query}
        onChange={(e) => search(e.target.value)}
        onFocus={() => {
          if ((partnerFor || browses) && query === "" && results.length === 0) search("");
        }}
        maxLength={MAX_SEARCH_QUERY_CHARS}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => (a + 1) % results.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => (a - 1 + results.length) % results.length);
          } else if (e.key === "Enter") {
            e.preventDefault();
            const pick = results[active];
            if (pick) onPick(pick);
          }
        }}
        placeholder={placeholder}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className="h-11 text-base"
      />
      {/* Out of the flow while the list is open, so the results sit right under the box (above a phone's keyboard). */}
      <p aria-live="polite" className={cn("text-sm text-muted-foreground", open ? "sr-only" : "min-h-5")}>
        {hint}
      </p>
      {missing && none(q)}
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label={partnerFor ? label : "Commanders"}
          className="flex flex-col divide-y divide-seam overflow-hidden rounded-lg border border-seam"
        >
          {results.map((card, i) => {
            const art = card.images?.front.artCrop;
            return (
              <li
                key={card.id}
                id={`${id}-option-${i}`}
                role="option"
                aria-selected={i === active}
                onClick={() => onPick(card)}
                onMouseEnter={() => setActive(i)}
                className={cn("flex cursor-pointer items-center gap-3 px-3 py-2", i === active && "bg-primary/10")}
              >
                {art ? (
                  <Image
                    src={art}
                    alt=""
                    width={64}
                    height={46}
                    unoptimized
                    className="h-11 w-16 shrink-0 rounded-md object-cover ring-1 ring-seam"
                  />
                ) : (
                  <span aria-hidden className="h-11 w-16 shrink-0 rounded-md bg-seam" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{displayName(card)}</span>
                  <span className="block truncate text-xs text-muted-foreground">{card.typeLine}</span>
                </span>
                <ColorIdentity identity={card.colorIdentity} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
