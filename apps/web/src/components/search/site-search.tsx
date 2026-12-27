"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import type { Route } from "next";
import { CircleHelp, Hammer, Search, TriangleAlert, X } from "lucide-react";
import type { CardId, CardSummary } from "@mtg/core/contract";
import { enterTarget, isCommanderName, MAX_CODE_SEARCH_CHARS, parseSearch, priceSearchStore } from "@mtg/core/search";
import { cn } from "cn";
import { ColorIdentity } from "@/components/deck/color-identity";
import { getApis } from "@/lib/api/client";
import { commanderShortName } from "@/lib/cards";
import { buildCommanderHref, FOCUS_RING, PHONE_HIT_AREA, searchHref } from "@/lib/constants";
import { buttonVariants } from "@/components/ui/button";
import { requestStore } from "@/lib/shown-prices";
import { SearchCodesDialog, SearchExampleText, SEARCH_STARTERS, type SearchExample } from "./search-codes";

/** Wait this long after the last keystroke before searching. */
const SEARCH_DELAY_MS = 180;
const MIN_QUERY = 2;
/** Suggestions under the box: enough to scan on a phone with the keyboard up. */
const LIMIT = 8;
/** Lets a press on a row land before the list closes. */
const CLOSE_DELAY_MS = 150;

/**
 * Finds cards from the header, by name or by search code (`t:dragon id:gruul`). A suggestion goes to its card page,
 * which links on to the commander page and to Build; "See all results" goes to the results page. What Enter does with
 * nothing picked by hand is `enterTarget`'s: a commander typed by name goes straight to Build.
 *
 * The header is already full at 390px, so phones get a button that opens a full-screen layer and
 * larger screens get the input inline. The input sits on the header's wood; the results list and the phone layer open
 * inside the header, so `paper` puts them back on paper.
 */
export function SiteSearch() {
  const [openOnPhone, setOpenOnPhone] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpenOnPhone(true)}
        aria-label="Search cards"
        className={cn(buttonVariants({ variant: "ghost", size: "icon-xl" }), "sm:hidden")}
      >
        <Search aria-hidden className="size-5" />
      </button>

      <div className="hidden sm:block sm:w-56 lg:w-72">
        <SearchField />
      </div>

      {openOnPhone && <PhoneSearchLayer onClose={() => setOpenOnPhone(false)} />}
    </>
  );
}

function PhoneSearchLayer({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // The codes dialog takes its own Escape first.
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div role="dialog" aria-modal="true" aria-label="Search cards" className="paper fixed inset-0 z-50 bg-background sm:hidden">
      <div className="flex items-center gap-2 border-b border-seam p-3">
        <div className="min-w-0 flex-1">
          <SearchField autoFocus onPicked={onClose} />
        </div>
        <button type="button" onClick={onClose} aria-label="Close search" className={buttonVariants({ variant: "ghost", size: "icon-xl" })}>
          <X aria-hidden className="size-5" />
        </button>
      </div>
    </div>
  );
}

/** What the search answered for one text. */
interface Answer {
  q: string;
  cards: CardSummary[];
  /** The first card's id when the text is its name and it can be the commander. */
  buildId: CardId | null;
  error: string | null;
}

async function lookUp(q: string, signal: AbortSignal): Promise<Answer> {
  const answer = (cards: CardSummary[], buildId: CardId | null = null): Answer => ({ q, cards, buildId, error: null });
  const failed = (message: string): Answer => ({ q, cards: [], buildId: null, error: message });
  const { catalog } = getApis();

  const parsed = parseSearch(q, { typing: true });
  if (parsed.kind === "query") {
    if (!parsed.tree) return answer([]);
    const store = priceSearchStore(q, undefined, requestStore());
    const found = await catalog.searchPage({ q, limit: LIMIT, ...(store ? { store } : {}) }, { signal });
    return found.ok ? answer(found.data.cards.map((hit) => hit.card)) : failed(found.error.message);
  }

  const found = await catalog.searchCards({ q, commanderEligible: false, limit: LIMIT }, { signal });
  if (!found.ok) return failed(found.error.message);
  const first = found.data[0];
  if (!first || !isCommanderName(q, first.name)) return answer(found.data);
  // Whether a card can lead a deck is the commander search's to say (legal, and not a Background).
  const commanders = await catalog.searchCards({ q, commanderEligible: true, limit: LIMIT }, { signal });
  return answer(found.data, commanders.ok && commanders.data.some((card) => card.id === first.id) ? first.id : null);
}

type Row =
  { kind: "build" | "card"; card: CardSummary } | { kind: "all" } | { kind: "example"; example: SearchExample } | { kind: "codes" };

function SearchField({ autoFocus = false, onPicked }: { autoFocus?: boolean; onPicked?: () => void }) {
  const id = useId();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  /** The row the player moved to with the arrows or the pointer; null until they do. */
  const [active, setActive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [codesOpen, setCodesOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const closing = useRef<number | undefined>(undefined);
  /** The call in flight, so a newer search can stop it competing for the connection with the one that matters. */
  const inFlight = useRef<AbortController | null>(null);
  /** The search sent for the text in the box, which an Enter waits on. */
  const asked = useRef<{ q: string; answer: Promise<Answer> } | null>(null);
  /** The text in the box now, to drop an Enter the player has since typed past. */
  const typed = useRef("");

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      window.clearTimeout(closing.current);
      inFlight.current?.abort();
      // Closing the box calls off an Enter still waiting on its answer.
      typed.current = "";
    },
    [],
  );

  function stop() {
    window.clearTimeout(timer.current);
    inFlight.current?.abort();
    inFlight.current = null;
    asked.current = null;
  }

  function run(q: string): Promise<Answer> {
    stop();
    const controller = new AbortController();
    inFlight.current = controller;
    const sent = lookUp(q, controller.signal);
    asked.current = { q, answer: sent };
    void sent.then((next) => {
      // A superseded search says nothing: its answer is either stale or the abort itself.
      if (controller.signal.aborted) return;
      setAnswer(next);
      setBusy(false);
    });
    return sent;
  }

  function type(value: string) {
    setQuery(value);
    setActive(null);
    stop();
    const q = value.trim();
    typed.current = q;
    if (q.length < MIN_QUERY) {
      setAnswer(null);
      setBusy(false);
      return;
    }
    setBusy(true);
    timer.current = window.setTimeout(() => void run(q), SEARCH_DELAY_MS);
  }

  function leave(href: Route) {
    type("");
    setFocused(false);
    input.current?.blur();
    onPicked?.();
    router.push(href);
  }

  const q = query.trim();
  const searchable = q.length >= MIN_QUERY;
  const parsed = searchable ? parseSearch(q, { typing: true }) : null;
  const ignored = parsed?.kind === "query" ? parsed.ignored : [];
  const fresh = answer !== null && answer.q === q ? answer : null;

  // While a new text is being searched, the last cards stay up rather than blanking the list on every letter.
  const rows: Row[] = q === "" ? [...SEARCH_STARTERS.map((example): Row => ({ kind: "example", example })), { kind: "codes" }] : [];
  if (searchable && answer) {
    const first = fresh?.cards[0];
    if (first && fresh?.buildId === first.id) rows.push({ kind: "build", card: first });
    rows.push(...answer.cards.map((card): Row => ({ kind: "card", card })));
    if (answer.cards.length > 0) rows.push({ kind: "all" });
    // Nothing found: the codes are the other way to look.
    else if (fresh && !fresh.error && !(parsed?.kind === "query" && !parsed.tree)) rows.push({ kind: "codes" });
  }

  /** The row Enter would take before the player moves: marked, so the highlight is always what Enter does. */
  function enterRow(): number {
    if (!fresh) return -1;
    const target = enterTarget(q, fresh.cards, fresh.buildId);
    if (target.kind === "results") return -1;
    return rows.findIndex((row) => row.kind === target.kind && "card" in row && row.card.id === target.card.id);
  }
  const highlighted = active ?? enterRow();

  function go(row: Row) {
    if (row.kind === "build") leave(buildCommanderHref(row.card.slug));
    else if (row.kind === "card") leave(`/card/${row.card.slug}` as Route);
    else if (row.kind === "all") leave(searchHref(q));
    else if (row.kind === "example") leave(searchHref(row.example.code));
    else setCodesOpen(true);
  }

  async function enter() {
    const picked = active === null ? undefined : rows[active];
    if (picked) return go(picked);
    if (!searchable) return;
    if (parseSearch(q).kind === "query") return leave(searchHref(q));
    // The rule reads the suggestions for this text, so a quick Enter waits for them.
    const found = await (asked.current?.q === q ? asked.current.answer : run(q));
    if (typed.current !== q) return;
    const target = found.error ? { kind: "results" as const } : enterTarget(q, found.cards, found.buildId);
    if (target.kind === "results") leave(searchHref(q));
    else if (target.kind === "build") leave(buildCommanderHref(target.card.slug));
    else leave(`/card/${target.card.slug}` as Route);
  }

  /** A code search with nothing usable says why, in the lines above, and nothing else. */
  const nothingUsable = parsed?.kind === "query" && !parsed.tree;
  const hint = !searchable
    ? ""
    : fresh?.error
      ? fresh.error
      : fresh && fresh.cards.length === 0 && !nothingUsable
        ? parsed?.kind === "query"
          ? "No cards match."
          : "No cards match that name."
        : busy && rows.length === 0
          ? "Searching…"
          : "";

  const listId = `${id}-results`;
  const open = focused && rows.length > 0;
  const shown = focused && (rows.length > 0 || hint !== "" || ignored.length > 0);

  return (
    <div className="relative">
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        ref={input}
        id={`${id}-input`}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && highlighted >= 0 ? `${id}-option-${highlighted}` : undefined}
        aria-label="Search cards and commanders"
        value={query}
        autoFocus={autoFocus}
        onChange={(e) => type(e.target.value)}
        maxLength={MAX_CODE_SEARCH_CHARS}
        onFocus={() => {
          window.clearTimeout(closing.current);
          setFocused(true);
        }}
        onBlur={() => {
          closing.current = window.setTimeout(() => setFocused(false), CLOSE_DELAY_MS);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            void enter();
          } else if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            const last = rows.length - 1;
            if (e.key === "ArrowDown") setActive(highlighted >= last ? 0 : highlighted + 1);
            else setActive(highlighted <= 0 ? last : highlighted - 1);
          }
        }}
        placeholder="Search cards"
        enterKeyHint="search"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className="h-9 w-full rounded-md border border-seam bg-background pr-10 pl-9 text-sm placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
      />
      <button
        type="button"
        aria-label="Search codes"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setCodesOpen(true)}
        className={cn(
          PHONE_HIT_AREA,
          FOCUS_RING,
          "absolute top-1 right-1 inline-flex size-7 items-center justify-center rounded-md text-primary hover:bg-primary/10",
        )}
      >
        <CircleHelp aria-hidden className="size-4" />
      </button>

      {shown && (
        <div className="paper absolute top-full right-0 left-0 z-50 mt-1 max-h-[70vh] overflow-y-auto rounded-lg border border-seam bg-sleeve shadow-lg">
          {ignored.length > 0 && (
            <ul aria-label="Not searched" className="flex flex-col gap-1 border-b border-seam px-3 py-2 text-sm">
              {ignored.map((term, i) => (
                <li key={i} className="flex gap-2">
                  <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
                  <span className="min-w-0">
                    <span className="font-mono break-all">{term.text}</span>: {term.reason}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p aria-live="polite" className="px-3 py-2 text-sm empty:hidden">
            {hint}
          </p>
          {open && (
            <ul id={listId} role="listbox" aria-label="Search results" className="flex flex-col divide-y divide-seam">
              {rows.map((row, i) => (
                <li
                  key={row.kind === "example" ? row.example.code : "card" in row ? `${row.kind}-${row.card.id}` : row.kind}
                  id={`${id}-option-${i}`}
                  role="option"
                  aria-selected={i === highlighted}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => go(row)}
                  // Movement, not entry: a pointer resting where the list opens has picked nothing.
                  onMouseMove={() => setActive(i)}
                  className={cn("flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2", i === highlighted && "bg-primary/10")}
                >
                  <RowContent row={row} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <SearchCodesDialog open={codesOpen} onOpenChange={setCodesOpen} onPick={(code) => leave(searchHref(code))} />
    </div>
  );
}

/** The box a row's icon sits in, as wide as a card's thumbnail, so every row's words start in one line. */
const ROW_LEAD = "flex h-9 w-14 shrink-0 items-center justify-center";

function RowContent({ row }: { row: Row }) {
  if (row.kind === "example") return <SearchExampleText {...row.example} />;
  // Under the examples there is no thumbnail to line up with.
  if (row.kind === "codes")
    return (
      <span className="flex items-center gap-2 text-sm font-semibold text-primary">
        <CircleHelp aria-hidden className="size-4" />
        All search codes
      </span>
    );
  if (row.kind === "all" || row.kind === "build") {
    const Icon = row.kind === "all" ? Search : Hammer;
    return (
      <>
        <span aria-hidden className={cn(ROW_LEAD, "text-primary")}>
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-primary">
          {row.kind === "all" ? "See all results" : `Build ${commanderShortName([row.card])}`}
        </span>
      </>
    );
  }
  const { card } = row;
  // The card's `small` printing, not `artCrop`: this box is 56x36, and the art crop is a 626x457 JPEG at
  // ~72 KB against `small`'s ~13 KB, so eight results cost half a megabyte for thumbnails. Cropped to the
  // art band — a card scaled to this width puts its art between roughly 10% and 57% of its height, and
  // 20% from the top centres that band in the window.
  const art = card.images?.front.small;
  return (
    <>
      {art ? (
        <Image
          src={art}
          alt=""
          width={146}
          height={204}
          unoptimized
          className="h-9 w-14 shrink-0 rounded-md object-cover object-[50%_20%] ring-1 ring-seam"
        />
      ) : (
        <span aria-hidden className="h-9 w-14 shrink-0 rounded-md bg-seam" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{card.name}</span>
        <span className="block truncate text-xs text-muted-foreground">{card.typeLine}</span>
      </span>
      <ColorIdentity identity={card.colorIdentity} />
    </>
  );
}
