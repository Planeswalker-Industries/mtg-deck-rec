"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import type { CardSearchHit, CardSummary, OwnershipInput } from "@mtg/core/contract";
import { enterTarget, MAX_CODE_SEARCH_CHARS, parseSearch, priceSearchStore } from "@mtg/core/search";
import { cn } from "cn";
import { ColorIdentity } from "@/components/deck/color-identity";
import { SearchCodesButton, SearchNotes } from "@/components/search/search-codes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import { requestStore } from "@/lib/shown-prices";

/** Wait this long after the last keystroke before searching. */
const SEARCH_DELAY_MS = 180;
/** Results listed at once: enough to scan without scrolling past the box on a phone. */
const SEARCH_LIMIT = 8;
/** Every color: the search takes an empty name only with a filter, and this one leaves nothing out. */
const ANY_COLOR = "WUBRG";

/** What the list shows, and the text it answers. `total` is told for searches with codes. */
interface Found {
  q: string;
  hits: CardSearchHit[];
  total: number | null;
}

const NOTHING: Found = { q: "", hits: [], total: null };

/**
 * A result: its art, its name over its type, and its colors. In a list narrower than 20rem (a book's left page) the art is
 * smaller, the name takes a second line rather than being cut off, and the type runs on under the colors.
 */
const HIT_ROW =
  "grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2 @max-[20rem]:gap-x-2 @max-[20rem]:px-2";
const HIT_ART = "col-start-1 row-start-1 row-end-3 h-11 w-12 shrink-0 rounded-md @min-[20rem]:w-16";

const isCodeSearch = (q: string) => parseSearch(q, { typing: true }).kind === "query";

/**
 * Finds a commander by name or search code as the player types: a combobox with arrow keys and Enter, each result shown
 * with its art. A name's first match is ready for Enter; a code can find hundreds, so Enter takes only a row the player
 * has moved to, and More lists the rest. `autoFocus` puts the cursor in the box on mount, for a page where picking a
 * commander is the only thing to do. `ownedOnly` limits the results to commanders the collection holds, and lists them
 * on focus while the field is empty; `none` then answers a name that finds none of them (never a code). `partnerFor`
 * makes it the second commander's field: only cards that pair legally with that one, all of them listed on focus before
 * a letter is typed. `submit` is for a page where Enter goes somewhere of its own (the Commanders page).
 */
export function CommanderPicker({
  onPick,
  submit,
  autoFocus = false,
  ownedOnly,
  partnerFor,
  none,
  label = "Commander",
  placeholder = "Search commanders…",
}: {
  onPick: (card: CardSummary, hit: CardSearchHit) => void;
  /**
   * Enter with no row picked: given what the text found. A row starts highlighted only where `enterTarget` would open it,
   * and each hit says whether it has a commander page.
   */
  submit?: (q: string, hits: readonly CardSearchHit[]) => void;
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
  const [found, setFound] = useState<Found>(NOTHING);
  const [status, setStatus] = useState<"idle" | "searching" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  /** The row the player moved to; null until they do. */
  const [active, setActive] = useState<number | null>(null);
  const request = useRef(0);
  /** Whether a search has answered yet, so a partner field doesn't say "none" before it has asked. */
  const [searched, setSearched] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  /** The collection's commanders are listed with no name typed, most played first. */
  const browses = ownedOnly !== undefined && partnerFor === undefined;

  /** One page of what `q` finds, from `offset`; null when it failed. */
  async function ask(q: string, offset: number): Promise<{ hits: CardSearchHit[]; total: number | null } | string> {
    const { catalog } = getApis();
    const narrowed = {
      commanderEligible: true,
      limit: SEARCH_LIMIT,
      ...(ownedOnly ? { ownedOnly } : {}),
      ...(partnerFor ? { partnerFor: partnerFor.id } : {}),
      ...(q === "" && browses ? { colorIdentity: ANY_COLOR } : {}),
    };
    if (isCodeSearch(q) || submit) {
      const store = priceSearchStore(q, undefined, requestStore());
      const r = await catalog.searchPage({ q, ...narrowed, ...(offset > 0 ? { offset } : {}), ...(store ? { store } : {}) });
      return r.ok ? { hits: r.data.cards, total: r.data.total } : r.error.message;
    }
    const r = await catalog.searchCards({ q, ...narrowed });
    return r.ok ? { hits: r.data.map((card) => ({ card })), total: null } : r.error.message;
  }

  async function send(q: string): Promise<CardSearchHit[] | null> {
    timer.current = undefined;
    const current = ++request.current;
    const answer = await ask(q, 0);
    if (current !== request.current) return null;
    setSearched(true);
    setActive(null);
    if (typeof answer === "string") {
      setFound(NOTHING);
      setError(answer);
      setStatus("error");
      return null;
    }
    setFound({ q, ...answer });
    setStatus("idle");
    return answer.hits;
  }

  async function more() {
    const current = ++request.current;
    setStatus("searching");
    const answer = await ask(found.q, found.hits.length);
    if (current !== request.current) return;
    if (typeof answer === "string") {
      setError(answer);
      setStatus("error");
      return;
    }
    const shown = new Set(found.hits.map((hit) => hit.card.id));
    setFound({ ...found, hits: [...found.hits, ...answer.hits.filter((hit) => !shown.has(hit.card.id))] });
    setStatus("idle");
  }

  function search(value: string) {
    setQuery(value);
    setActive(null);
    window.clearTimeout(timer.current);
    timer.current = undefined;
    request.current++;
    const q = value.trim();
    const parsed = parseSearch(q, { typing: true });
    // A partner field and a collection's list their matches with no name typed; any other search needs two letters.
    const all = q === "" && browses;
    if ((q.length < 2 && !partnerFor && !all) || (parsed.kind === "query" && !parsed.tree)) {
      setFound(NOTHING);
      setStatus("idle");
      return;
    }
    setStatus("searching");
    timer.current = window.setTimeout(() => void send(q), SEARCH_DELAY_MS);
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

  const q = query.trim();
  const parsed = parseSearch(q, { typing: true });
  const isCode = parsed.kind === "query";
  // The collection's list stands only under an empty field: typed text waits for its own rows, a code above all.
  const hits = browses && found.q === "" && q !== "" ? [] : found.hits;

  /** The row Enter takes before the player moves, so the highlight is always what Enter does. */
  function enterRow(): number {
    const first = hits[0];
    if (!first) return -1;
    if (!submit) return isCode ? -1 : 0;
    // Every hit is a commander, so the first can be built by name.
    const target =
      found.q === q
        ? enterTarget(
            q,
            hits.map((hit) => hit.card),
            first.card.id,
          )
        : null;
    return target && target.kind !== "results" ? 0 : -1;
  }
  const highlighted = active ?? enterRow();

  async function enter() {
    // A row the player moved to is taken as it stands, even with a search on its way.
    const moved = active === null ? undefined : hits[active];
    if (moved) return onPick(moved.card, moved);
    if (submit) {
      if (q.length < 2) return;
      if (isCode) return submit(q, []);
      window.clearTimeout(timer.current);
      const answered = found.q === q ? hits : await send(q);
      if (answered) submit(q, answered);
      return;
    }
    // Never guess between a code's matches: Enter only hurries the search.
    if (isCode) {
      if (timer.current === undefined) return;
      window.clearTimeout(timer.current);
      void send(q);
      return;
    }
    // An empty field takes the first of the collection's list, as its highlight says.
    if (q.length < 2 && !partnerFor && !(browses && q === "")) return;
    // The rows on screen may still be an earlier text's: a quick Enter waits for this one's.
    let answered = hits;
    if (found.q !== q) {
      window.clearTimeout(timer.current);
      answered = (await send(q)) ?? [];
    }
    const first = answered[0];
    if (first) onPick(first.card, first);
  }

  const listId = `${id}-results`;
  const open = hits.length > 0;
  /** A name none of the collection's commanders answer, or a collection with no commander at all. Never a code's. */
  const missing =
    none !== undefined && !isCode && status === "idle" && searched && !open && found.q === q && (q.length >= 2 || (q === "" && browses));
  const hint =
    status === "searching"
      ? "Searching…"
      : status === "error"
        ? error
        : status === "idle" && searched && hits.length === 0 && found.q === q && (partnerFor || q.length >= 2) && !missing
          ? q === ""
            ? "None to pick from."
            : isCode
              ? "No commanders match that search."
              : "No commanders match that name."
          : "";

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${id}-input`} className="text-base font-semibold">
        {label}
      </Label>
      <div className="relative">
        <Input
          ref={input}
          id={`${id}-input`}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && highlighted >= 0 ? `${id}-option-${highlighted}` : undefined}
          value={query}
          onChange={(e) => search(e.target.value)}
          onFocus={() => {
            if ((partnerFor || browses) && query === "" && hits.length === 0) search("");
          }}
          maxLength={MAX_CODE_SEARCH_CHARS}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void enter();
            } else if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              const last = hits.length - 1;
              if (e.key === "ArrowDown") setActive(highlighted >= last ? 0 : highlighted + 1);
              else setActive(highlighted <= 0 ? last : highlighted - 1);
            }
          }}
          placeholder={placeholder}
          enterKeyHint="search"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="h-11 pr-10 text-base"
        />
        <SearchCodesButton
          onPick={(code) => {
            search(code);
            input.current?.focus();
          }}
          className="absolute top-1/2 right-1.5 -translate-y-1/2"
        />
      </div>
      <SearchNotes ignored={parsed.kind === "query" ? parsed.ignored : []} />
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
          className="@container flex flex-col divide-y divide-seam overflow-hidden rounded-lg border border-seam"
        >
          {hits.map((hit, i) => {
            const { card } = hit;
            const art = card.images?.front.artCrop;
            return (
              <li
                key={card.id}
                id={`${id}-option-${i}`}
                role="option"
                aria-selected={i === highlighted}
                onClick={() => onPick(card, hit)}
                // Movement, not entry: a pointer resting where the list opens has picked nothing.
                onMouseMove={() => setActive(i)}
                className={cn(HIT_ROW, i === highlighted && "bg-primary/10")}
              >
                {art ? (
                  <Image src={art} alt="" width={64} height={46} unoptimized className={cn(HIT_ART, "object-cover ring-1 ring-seam")} />
                ) : (
                  <span aria-hidden className={cn(HIT_ART, "bg-seam")} />
                )}
                <span className="col-start-2 row-start-1 line-clamp-2 self-end leading-tight font-semibold @min-[20rem]:line-clamp-1">
                  {displayName(card)}
                </span>
                <span className="col-start-2 col-end-4 row-start-2 truncate self-start text-xs text-muted-foreground @min-[20rem]:col-end-3">
                  {card.typeLine}
                </span>
                <ColorIdentity identity={card.colorIdentity} className="col-start-3 row-start-1 @min-[20rem]:row-end-3" />
              </li>
            );
          })}
        </ul>
      )}
      {open && isCode && found.total !== null && (
        <div className="flex items-center justify-between gap-2">
          <p role="status" className="text-sm">
            {found.total.toLocaleString("en-US")} {found.total === 1 ? "match" : "matches"}
          </p>
          {hits.length < found.total && (
            <Button type="button" variant="outline" size="lg" disabled={status === "searching"} onClick={() => void more()}>
              More
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
