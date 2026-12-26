"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDownAZ, ArrowDownZA, Crown, Plus, Search, X } from "lucide-react";
import type { CardSearchSort, CardSummary, CardTypeFilter, OwnershipInput } from "@mtg/core/contract";
import { canAdd, CURVE_TOP_MANA_VALUE, withinColorIdentity, withOffColorPartners } from "@mtg/core/journey";
import { MAX_SEARCH_OFFSET } from "@mtg/core/schemas";
import { MAX_CODE_SEARCH_CHARS, parseSearch } from "@mtg/core/search";
import { cn } from "cn";
import { EMPTY_CARD_FILTERS, FilterWheels } from "@/components/cards/card-filters";
import { DealtCard } from "@/components/cards/dealt-card";
import { ZoomableCard } from "@/components/cards/card-zoom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { CollectionMode } from "@/components/deck/use-deck-tool";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import { cardCategoryLabel } from "@/lib/labels";
import { PILL_OFF, PILL_ON, TEXT_LINK, FOCUS_RING } from "@/lib/constants";
import { BasicLandButtons } from "./basic-land-buttons";
import type { DeckBuilderState } from "./use-deck-builder";
import { usePartnerSet } from "./use-partner-set";
import { ErrorText } from "@/components/ui/error-text";
import { SearchCodesButton, SearchNotes } from "@/components/search/search-codes";
import { useCodeSearch } from "@/components/search/use-code-search";

/**
 * Typing waits this long before searching, so a word is one request rather than one per letter. It has to sit above a
 * comfortable typing cadence or it stops debouncing anything: at 250 ms, a phone typist at ~320 ms a character fired a
 * request on all seventeen letters of "angel of serenity" and pulled 5.5 MB of card images doing it.
 */
const SEARCH_DEBOUNCE_MS = 350;
/** Results per page; "More cards" asks for the next page. */
const PAGE_SIZE = 20;
/** A name search needs this many letters; with fewer, the filters alone decide. */
const MIN_NAME_CHARS = 2;

/** The type pips, in the order a player scans for them. Legendary is a supertype, but it narrows like the rest. */
const TYPES: CardTypeFilter[] = [
  "legendary",
  "creature",
  "instant",
  "sorcery",
  "artifact",
  "enchantment",
  "planeswalker",
  "land",
  "battle",
];
const TYPE_LABELS: Record<CardTypeFilter, string> = { ...cardCategoryLabel, legendary: "Legendary" };

/**
 * The collection, as the search panel sees it: whether results are limited to owned cards. Owned only is the deck
 * tool's "only" setting, so it limits the replacements too; All cards puts it back to owned first. `mode` is null
 * when there is no collection to limit by.
 */
export interface BuilderCollection {
  mode: CollectionMode | null;
  onChange: (mode: CollectionMode) => void;
  /** Sent with every search while Owned only is on. */
  ownedOnly?: OwnershipInput | undefined;
}
const MANA_VALUES = Array.from({ length: CURVE_TOP_MANA_VALUE + 1 }, (_, i) => i);

/**
 * A row of filter pills: one line at every width, scrolled sideways (a swipe, a trackpad, or the mouse wheel, which the
 * row turns sideways). It spans the panel edge to edge. `py-1 -my-1` gives the scrolling row's focus ring room so
 * `overflow-x-auto` doesn't clip it top and bottom, without changing the row's outer height.
 */
const PILL_ROW = "-mx-4 flex gap-1.5 overflow-x-auto px-4 py-1 -my-1 [scrollbar-width:none]";

/**
 * A mouse wheel over a sideways row scrolls it sideways, so the pills past the edge are in reach without a trackpad.
 * The wheel is the row's only while the row can still move that way; at either end it scrolls the page again.
 */
function useWheelSideways() {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    function onWheel(e: WheelEvent) {
      if (!el || e.deltaX !== 0 || e.deltaY === 0) return;
      const max = el.scrollWidth - el.clientWidth;
      if ((e.deltaY < 0 && el.scrollLeft <= 0) || (e.deltaY > 0 && el.scrollLeft >= max)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  return row;
}

/**
 * What the panel asks for. Types narrow (a card must carry every one picked: creature and artifact is artifact
 * creatures); costs widen (any one picked). An empty list is the All types or Any cost pill.
 */
interface Query {
  name: string;
  cardTypes: CardTypeFilter[];
  manaValues: number[];
  /** Results are always alphabetical; the button flips the direction. */
  sort: CardSearchSort;
}

/** The list with `value` added, or taken out when it was already in: a pill is a toggle. */
const toggled = <T,>(list: readonly T[], value: T): T[] => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

/**
 * There is deliberately no "loading" state here. A search in flight is tracked beside the results, not in place of
 * them, so the cards already on screen stay on screen while the next answer is on its way: replacing them unmounted
 * twenty images, collapsed the grid, and made every keystroke a blank panel that slowly filled back in — including
 * for the cards both searches had in common, whose images were already decoded.
 */
type Results =
  | { status: "idle" }
  | { status: "error"; message: string }
  | { status: "ready"; cards: CardSummary[]; more: boolean; scope: string; total: number | null };

const isLegendaryCreature = (card: CardSummary) => {
  const front = card.typeLine.split(" // ")[0] ?? card.typeLine;
  return /\bLegendary\b/.test(front) && /\bCreature\b/.test(front);
};

/** The box's text as a search: a name, or codes with what they leave out. */
const readBox = (name: string) => parseSearch(name, { typing: true });

/**
 * A search needs a name of two letters or more, or a type or cost pill. The commander's colours alone are not a
 * search: they narrow every search, but browsing on them alone filled the panel whenever the box was emptied, with
 * cards that looked like results for the last letter left in it. A code with nothing usable in it searches nothing.
 */
const searchable = (q: Query) => {
  const parsed = readBox(q.name);
  if (parsed.kind === "query") return parsed.tree !== null;
  return q.name.length >= MIN_NAME_CHARS || q.cardTypes.length > 0 || q.manaValues.length > 0;
};

function Pill({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        `${FOCUS_RING} shrink-0 whitespace-nowrap rounded-full border px-3 py-1 text-sm font-semibold transition-colors`,
        pressed ? PILL_ON : PILL_OFF,
      )}
    >
      {children}
    </button>
  );
}

/**
 * Owned only or all cards, for a player with a collection; a link to import one for a player without. It is the deck
 * tool's collection setting, so it limits the replacements too.
 */
function CollectionFilter({ collection }: { collection: BuilderCollection }) {
  if (collection.mode === null) {
    return (
      <p className="text-sm text-muted-foreground">
        <Link href="/collection/import" className={cn(TEXT_LINK, "font-semibold")}>
          Add your collection
        </Link>{" "}
        to search only the cards you own.
      </p>
    );
  }
  return (
    <div className="flex items-center gap-2 text-sm">
      <span id="builder-collection-label" className="text-muted-foreground">
        Show
      </span>
      <Select
        value={collection.mode === "only" ? "only" : "all"}
        onValueChange={(value) => collection.onChange(value === "only" ? "only" : "first")}
      >
        <SelectTrigger aria-labelledby="builder-collection-label" size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          <SelectItem value="all">All cards</SelectItem>
          <SelectItem value="only">Owned only</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * Finds cards to put in the deck: card types (all of them), mana values (any of them) and a name or search codes, always within the
 * commander's colours, alphabetical either way, and limited to owned cards when the player asks. A deck with no
 * commander yet searches commanders only. With no name, a type or cost pill browses; the commander's colours alone
 * are not a search, so an empty box with no pill shows nothing.
 *
 * Requests go out from the controls' own handlers, a short pause after the last change. A newer search aborts the one
 * before it and a counter drops any answer that still arrives, and the cards already found stay on screen, dimmed,
 * until the next set is ready to take their place.
 */
export function CardSearchPanel({
  builder,
  colorIdentity,
  collection,
}: {
  builder: DeckBuilderState;
  colorIdentity: string | undefined;
  collection?: BuilderCollection | undefined;
}) {
  const [query, setQuery] = useState<Query>({ name: "", cardTypes: [], manaValues: [], sort: "name_asc" });
  const typeRow = useWheelSideways();
  const [text, setText] = useState("");
  const [results, setResults] = useState<Results>({ status: "idle" });
  const [pending, setPending] = useState(false);
  const request = useRef(0);
  /** The search waiting out the typing pause; null once it has gone (or there is none). */
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The name box, which takes focus back after an add or Clear so the next card can be typed straight away. */
  const box = useRef<HTMLInputElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const resultsId = useId();
  const [picked, setPicked] = useState<CardSummary["id"] | null>(null);
  const highlight = useRef<HTMLLIElement>(null);
  /** The call in flight, so a newer search can stop it rather than just ignore what it eventually says. */
  const inFlight = useRef<AbortController | null>(null);
  /**
   * The commander's colours as of the latest render. A search waits out the typing pause, and the commander can change
   * in the meantime (the Commander button on a result), so it reads them when it goes out.
   */
  const identityRef = useRef(colorIdentity);
  const searchedIdentity = useRef(colorIdentity);
  /** Read when a search goes out, like the colours: Owned only and the commander can change during the pause. */
  const ownedOnly = collection?.ownedOnly;
  const ownedRef = useRef(ownedOnly);
  // The ownership object is rebuilt on every render of the tool, so a change is told by this key, not by identity.
  const ownedKey = ownedOnly === undefined ? "" : ownedOnly.kind === "session" ? `session:${ownedOnly.ownedCardIds.length}` : "account";
  const searchedOwned = useRef(ownedKey);
  /** A deck with no commander yet searches commanders only, so the first card picked can lead it. */
  const commanderless = builder.deck.commanders.length === 0;
  const commanderlessRef = useRef(commanderless);
  // Changing commander or ownership can change what a result does, even before the new search starts.
  const scope = `${colorIdentity ?? "commanderless"}|${ownedKey}`;
  const searching = pending || (results.status === "ready" && results.scope !== scope);
  /** Who can join a lone commander: Partner shows on these cards only. */
  const partners = usePartnerSet(builder.deck.commanders.length === 1 ? builder.commanders[0] : undefined, ownedOnly, ownedKey);
  const parsed = readBox(query.name);
  const isCode = parsed.kind === "query";
  // The partners are matched by name text here, which a code can't be: its matches are asked for by id.
  const partnerCodes = useCodeSearch(partners.cards.length > 0 ? query.name : "");
  /** A card the deck's colours keep out of the 99: a partner from outside them can only join the commander. */
  const outsideColors = (card: CardSummary) => colorIdentity !== undefined && !withinColorIdentity(card, colorIdentity);
  /** The results, with the commander's partners from outside its colours put back in (they bring their own). */
  const listed =
    results.status !== "ready"
      ? []
      : colorIdentity === undefined || partners.cards.length === 0
        ? results.cards
        : withOffColorPartners(
            results.cards,
            partnerCodes.isCode ? partners.cards.filter((card) => partnerCodes.ids?.has(card.id)) : partners.cards,
            colorIdentity,
            { ...query, name: !isCode && query.name.length >= MIN_NAME_CHARS ? query.name : "" },
            results.more,
          );

  // Only offer safe additions from the name box. Removing a card or changing partners needs its own button.
  const choices = searching ? [] : listed.filter((card) => commanderless || (canAdd(builder.deck, card) && !outsideColors(card)));
  const selected = choices.find((card) => card.id === picked);
  const direct = results.status === "ready" && !results.more && listed.length === 1 ? choices[0] : undefined;

  useEffect(() => {
    const row = highlight.current;
    if (!row || !controls.current) return;
    // The filter strip can wrap, so leave room for its actual height when moving back up a long grid.
    row.style.scrollMarginTop = `calc(${controls.current.offsetHeight}px + var(--deck-bar-height, 0px) + 1rem)`;
    row.scrollIntoView({ block: "nearest" });
  }, [selected?.id]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      inFlight.current?.abort();
    },
    [],
  );

  async function search(q: Query, offset: number) {
    const colorIdentity = identityRef.current;
    const id = ++request.current;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setPending(true);
    setPicked(null);
    const asked = {
      limit: PAGE_SIZE,
      offset,
      sort: q.sort,
      ...(commanderlessRef.current ? { commanderEligible: true } : {}),
      ...(ownedRef.current ? { ownedOnly: ownedRef.current } : {}),
      ...(colorIdentity !== undefined ? { colorIdentity } : {}),
      ...(q.cardTypes.length > 0 ? { cardTypes: q.cardTypes } : {}),
      ...(q.manaValues.length > 0 ? { manaValues: q.manaValues } : {}),
    };
    const code = readBox(q.name).kind === "query";
    const answer = code
      ? await getApis()
          .catalog.searchPage({ ...asked, q: q.name }, { signal: controller.signal })
          .then((r) => (r.ok ? { ok: true as const, data: r.data.cards.map((hit) => hit.card), total: r.data.total } : r))
      : await getApis()
          .catalog.searchCards({ ...asked, q: q.name.length >= MIN_NAME_CHARS ? q.name : "" }, { signal: controller.signal })
          .then((r) => (r.ok ? { ok: true as const, data: r.data, total: null } : r));
    // A superseded search says nothing: it was aborted, so its answer is either stale or the abort itself.
    if (id !== request.current) return;
    inFlight.current = null;
    setPending(false);
    if (!answer.ok) {
      setResults({ status: "error", message: answer.error.message });
      return;
    }
    const { data, total } = answer;
    // A code search says how many there are; past the last offset a search may ask for, there is no next page.
    const more = total === null ? data.length === PAGE_SIZE : offset + PAGE_SIZE < total && offset + PAGE_SIZE <= MAX_SEARCH_OFFSET;
    setResults((prev) => {
      if (offset === 0 || prev.status !== "ready") return { status: "ready", cards: data, more, scope, total };
      // A commander search drops Backgrounds from a larger page on the server, so the next page can start a few cards
      // early: keep each card once.
      const shown = new Set(prev.cards.map((c) => c.id));
      return { status: "ready", cards: [...prev.cards, ...data.filter((c) => !shown.has(c.id))], more, scope, total };
    });
  }

  /** Runs a search after the typing pause, replacing one still waiting. */
  function schedule(q: Query) {
    if (timer.current) clearTimeout(timer.current);
    // An earlier request can finish during this pause, before search() has a chance to supersede it.
    request.current++;
    inFlight.current?.abort();
    timer.current = setTimeout(() => {
      timer.current = null;
      void search(q, 0);
    }, SEARCH_DEBOUNCE_MS);
  }

  // A new commander means new colours: the results on screen were found for the old ones, so the search runs again,
  // after the same pause as typing. An effect because the colours change with the deck, which the builder owns, not
  // with anything this panel handles.
  useEffect(() => {
    identityRef.current = colorIdentity;
    ownedRef.current = ownedOnly;
    commanderlessRef.current = commanderless;
    if (searchedIdentity.current === colorIdentity && searchedOwned.current === ownedKey) return;
    searchedIdentity.current = colorIdentity;
    searchedOwned.current = ownedKey;
    if (!searchable(query)) return;
    schedule(query);
    // Keyed on the colours and the collection: a query change searches from its own handler. A commander appearing or
    // leaving changes the colours too, so commander-only follows along.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colorIdentity, ownedKey, commanderless]);

  function change(next: Partial<Query>) {
    const q: Query = { ...query, ...next };
    setQuery(q);
    setPicked(null);
    if (timer.current) clearTimeout(timer.current);
    if (!searchable(q)) {
      timer.current = null;
      request.current++;
      inFlight.current?.abort();
      inFlight.current = null;
      setPending(false);
      setResults({ status: "idle" });
      return;
    }
    setPending(true);
    schedule(q);
  }

  /** Empties the box and lifts both filters, which also drops the results and any search still waiting. */
  function clear() {
    setText("");
    change({ name: "", cardTypes: [], manaValues: [] });
    box.current?.focus();
  }

  /**
   * Puts a card in the deck, then empties the name box and hands it focus again, for a player typing their list in one
   * card after another. The type and cost pills stay as they are.
   */
  function addCard(card: CardSummary) {
    if (commanderless) builder.makeCommander(card, "replace");
    else builder.add(card);
    if (!isCode) setText("");
    // Browsing by type or cost alone leaves the query unchanged, and one code search often holds several picks: keep
    // the loaded pages ready for the next one.
    if (query.name && !isCode) change({ name: "" });
    else setPicked(null);
    box.current?.focus();
  }

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "Escape" && (selected || text)) {
      event.preventDefault();
      if (selected) setPicked(null);
      else {
        setText("");
        change({ name: "" });
      }
      return;
    }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && choices.length) {
      event.preventDefault();
      const down = event.key === "ArrowDown";
      const current = selected ? choices.indexOf(selected) : down ? -1 : 0;
      const next = (current + (down ? 1 : -1) + choices.length) % choices.length;
      setPicked(choices[next]!.id);
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (event.repeat) return;
    // First Enter flushes a pending search. Never guess between matches or act on the previous search.
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
      void search(query, 0);
      return;
    }
    const choice = selected ?? direct;
    if (choice) addCard(choice);
  }

  const nextSort: CardSearchSort = query.sort === "name_asc" ? "name_desc" : "name_asc";
  const sortLabel = { name_asc: "A to Z", name_desc: "Z to A" } as const;

  const commanderCount = builder.deck.commanders.length;
  /** Cards on screen right now. While they are there, a search in flight dims them rather than taking them away. */
  const showing = listed.length > 0 ? listed : null;

  function searchStatus() {
    if (searching) return "Searching…";
    if (results.status === "error") return null;
    // A code with nothing usable says why in the notice under the box.
    if (parsed.kind === "query" && !parsed.tree) return null;
    if (results.status === "idle") {
      if (query.name) return "Type at least two letters to search by name.";
      return commanderless
        ? "Pick a commander first. Type a name, or pick a type or a cost to browse cards that can lead a deck."
        : "Type a card name, or pick a type or a cost to browse cards in your commander's colors.";
    }
    if (!showing) {
      if (isCode) {
        if (ownedOnly) return "None of the cards you own match that search.";
        return commanderless ? "No commanders match that search." : "No cards in this deck's colors match that search.";
      }
      if (ownedOnly) return "None of the cards you own match. Try fewer filters, or show all cards.";
      return commanderless
        ? "No commanders match. Try a shorter name or fewer filters."
        : "No cards in this deck's colors match. Try a shorter name or fewer filters.";
    }
    if (selected) {
      return (
        <>
          Enter to {commanderless ? "lead with" : "add"} <strong>{displayName(selected)}</strong>. Esc to cancel.
        </>
      );
    }
    return (
      <>
        {showing.length}
        {results.status === "ready" && results.total !== null && results.total > showing.length && ` of ${results.total}`}{" "}
        {showing.length === 1 ? "card" : "cards"} shown
        {choices.length > 0 && (
          <span className="max-sm:sr-only">
            {" "}
            · {!direct && "↑ ↓ to choose, "}Enter to {commanderless ? "pick a commander" : "add"}
          </span>
        )}
      </>
    );
  }

  return (
    <section aria-label="Add cards" className="flex flex-col gap-3">
      {/*
        Stuck while the results scroll. On a phone the page scrolls, so it stops below the deck tool's sticky deck bar
        (--deck-bar-height, 0 where there is none); from lg the sidebar is the scroll area, so it sticks to the sidebar's
        top. It spans the sheet it sits on, edge to edge, with a rule under it rather than a raised box of its own.
      */}
      <div
        ref={controls}
        className="sticky top-[var(--deck-bar-height,0px)] z-20 -mx-4 flex flex-col gap-2 border-b border-seam paper-ground px-4 py-3 lg:top-0"
      >
        <div ref={typeRow} role="group" aria-label="Card type" className={PILL_ROW}>
          <Pill pressed={query.cardTypes.length === 0} onClick={() => change({ cardTypes: [] })}>
            All
          </Pill>
          {TYPES.map((t) => (
            <Pill key={t} pressed={query.cardTypes.includes(t)} onClick={() => change({ cardTypes: toggled(query.cardTypes, t) })}>
              {TYPE_LABELS[t]}
            </Pill>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={box}
              type="search"
              aria-label="Card name"
              // Focus comes back here after every add, so while it is empty Ctrl/⌘ Z undoes the deck (useHistoryKeys).
              data-deck-history-when-empty=""
              maxLength={MAX_CODE_SEARCH_CHARS}
              aria-controls={showing ? resultsId : undefined}
              onKeyDown={onSearchKey}
              onBlur={() => setPicked(null)}
              onPointerDown={() => setPicked(null)}
              placeholder={commanderless ? "Search for a commander" : "Search by name or code"}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                change({ name: e.target.value.trim() });
              }}
              className="pr-10 pl-9 text-base sm:text-sm [&::-webkit-search-cancel-button]:hidden"
            />
            <SearchCodesButton
              onPick={(code) => {
                setText(code);
                change({ name: code });
                box.current?.focus();
              }}
              className="absolute top-1/2 right-1 -translate-y-1/2"
            />
          </div>
          {/* Results are always alphabetical; this flips the direction, and the label says which way it runs now. */}
          <Button
            type="button"
            variant="outline"
            aria-label={`Sorted ${sortLabel[query.sort]}. Sort ${sortLabel[nextSort]}`}
            title={`Sort ${sortLabel[nextSort]}`}
            onClick={() => change({ sort: nextSort })}
            className="shrink-0 font-mono"
          >
            {query.sort === "name_asc" ? <ArrowDownAZ aria-hidden /> : <ArrowDownZA aria-hidden />}
            {query.sort === "name_asc" ? "A–Z" : "Z–A"}
          </Button>
          {/* Clears the name and both filters at once; the browser's own clear cross only emptied the box. */}
          {(text !== "" || query.cardTypes.length > 0 || query.manaValues.length > 0) && (
            <Button type="button" variant="ghost" onClick={clear} className="shrink-0">
              <X aria-hidden /> Clear
            </Button>
          )}
        </div>
        {/* Inside the controls, which stay in view: under them it would slide out of sight as the results scroll. */}
        <SearchNotes ignored={parsed.kind === "query" ? parsed.ignored : []} />
        {/*
          Cost and the collection on the left, the commander's basic lands on the right, one row. Cost opens the mana
          value wheel; the commander already fixes the colours, so there is no colour wheel.
        */}
        <div className="flex flex-wrap items-center gap-2">
          <FilterWheels
            colors={false}
            centred
            value={{ ...EMPTY_CARD_FILTERS, manaValues: new Set(query.manaValues) }}
            onChange={(next) => change({ manaValues: MANA_VALUES.filter((mv) => next.manaValues.has(mv)) })}
            className="w-32 shrink-0"
          />
          {collection && <CollectionFilter collection={collection} />}
          <BasicLandButtons identity={colorIdentity} onAdd={(land) => builder.add(land)} />
        </div>
      </div>

      {/* Keep the live region mounted across searches so the result count and highlighted card are announced. */}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {searchStatus()}
      </p>
      {!searching && results.status === "error" && <ErrorText>{results.message}</ErrorText>}
      {showing !== null && (
        <>
          <ul
            id={resultsId}
            aria-label="Search results"
            aria-busy={searching}
            inert={searching}
            className={cn(
              "grid grid-cols-3 gap-x-2 gap-y-4 transition-opacity sm:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4",
              searching && "opacity-60",
            )}
          >
            {showing.map((card) => {
              const addable = commanderless || canAdd(builder.deck, card);
              // A Background never leads: it only joins a commander that says Choose a Background, through Partner.
              const canLead = isLegendaryCreature(card) && card.partner !== "background" && !builder.deck.commanders.includes(card.id);
              const canPartner = commanderCount === 1 && partners.ids.has(card.id) && !(addable && outsideColors(card));
              // A companion waits beside the 100 once there is a commander to judge it against (T126). Validation says
              // whether its condition holds; the button only puts it in place.
              const canCompanion =
                card.companion === true &&
                commanderCount > 0 &&
                !builder.deck.commanders.includes(card.id) &&
                builder.companion?.id !== card.id &&
                !outsideColors(card);
              return (
                <li
                  key={card.id}
                  ref={selected?.id === card.id ? highlight : null}
                  aria-current={selected?.id === card.id ? "true" : undefined}
                  className="flex min-w-0 scroll-mb-[calc(var(--deck-stats-dock,0px)+1rem)] flex-col gap-1 rounded-md aria-current:outline-2 aria-current:outline-offset-2 aria-current:outline-primary"
                >
                  {/* Click or tap only: this panel scrolls, and a hover-opened card got stuck open (see `hover`). */}
                  <ZoomableCard card={card} hover={false}>
                    <DealtCard
                      card={card}
                      variant="normal"
                      alt=""
                      sizes="(min-width: 1024px) 120px, 30vw"
                      className={cn(!addable && "opacity-50")}
                    />
                  </ZoomableCard>
                  {/* Two lines whatever the name, so the Add buttons line up across the row. */}
                  <span className="line-clamp-2 min-h-[2lh] text-sm leading-tight font-semibold">{displayName(card)}</span>
                  {commanderless ? (
                    <Button
                      type="button"
                      size="sm"
                      aria-label={`Make ${card.name} the commander`}
                      onClick={() => addCard(card)}
                      className="h-8"
                    >
                      <Crown aria-hidden /> Lead
                    </Button>
                  ) : addable && outsideColors(card) ? (
                    // Outside the deck's colours, so not for the 99: it can only join the commander, in the Add button's place.
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Add ${card.name} as a second commander`}
                      onClick={() => builder.makeCommander(card, "partner")}
                      className="h-8"
                    >
                      <Crown aria-hidden className="size-4" /> Partner
                    </Button>
                  ) : addable ? (
                    <Button type="button" size="sm" aria-label={`Add ${card.name}`} onClick={() => addCard(card)} className="h-8">
                      <Plus aria-hidden className="size-4" /> Add
                    </Button>
                  ) : (
                    // A card already in the deck says so, and turns into Remove under the mouse or keyboard focus. Touch has
                    // no hover, so there it says Remove outright rather than let "In deck" take a card out.
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Remove ${card.name} from the deck`}
                      onClick={() => builder.remove(card)}
                      className="h-8 hover:border-cut/60 hover:text-cut focus-visible:text-cut [@media(hover:none)]:text-cut"
                    >
                      <span className="group-hover/button:hidden group-focus-visible/button:hidden [@media(hover:none)]:hidden">
                        In deck
                      </span>
                      <span className="hidden group-hover/button:inline group-focus-visible/button:inline [@media(hover:none)]:inline">
                        Remove
                      </span>
                    </Button>
                  )}
                  {!commanderless && canLead && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Make ${card.name} the commander`}
                      onClick={() => builder.makeCommander(card, "replace")}
                      className="h-11 text-xs sm:h-7"
                    >
                      <Crown aria-hidden className="size-3.5" /> Commander
                    </Button>
                  )}
                  {canPartner && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Add ${card.name} as a second commander`}
                      onClick={() => builder.makeCommander(card, "partner")}
                      className="h-11 text-xs sm:h-7"
                    >
                      Partner
                    </Button>
                  )}
                  {canCompanion && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Make ${card.name} the companion`}
                      onClick={() => builder.setCompanion(card)}
                      className="h-11 text-xs sm:h-7"
                    >
                      Companion
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {results.status === "ready" && results.more && (
            <Button type="button" variant="outline" disabled={searching} onClick={() => void search(query, results.cards.length)}>
              More cards
            </Button>
          )}
        </>
      )}
    </section>
  );
}
