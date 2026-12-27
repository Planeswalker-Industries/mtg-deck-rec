"use client";

import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { CircleHelp, Funnel, Search } from "lucide-react";
import type { CardPageSort, CardSearchHit, CardSearchPageInput } from "@mtg/core/contract";
import { MAX_SEARCH_OFFSET, SEARCH_PAGE_SIZE } from "@mtg/core/schemas";
import { MAX_CODE_SEARCH_CHARS, parseSearch, priceSearchStore } from "@mtg/core/search";
import { cn } from "cn";
import { PriceTag } from "@/components/cards/buy-price";
import { CardPlate } from "@/components/cards/card-plate";
import { PocketGrid, type PocketItem } from "@/components/cards/pocket-grid";
import { DeckViewToggle, useDeckView } from "@/components/decks/deck-view";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { PageLoading } from "@/components/ui/page-loading";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import {
  buildCommanderHref,
  LABELLED_ICON,
  PAGE_TITLE,
  PLATE_COLUMNS,
  SEARCH_FOR_COMMANDER,
  SEARCH_FOR_PARAM,
  searchHref,
  SECTION_TITLE,
} from "@/lib/constants";
import { useRequestStore } from "@/lib/shown-prices";
import { SearchCodesDialog, SearchExamples, SearchNotes } from "./search-codes";

/** A name shorter than this isn't searched. */
const MIN_QUERY = 2;

/** The empty string is the search's own order: most played for codes, best match for a name. */
type Sort = CardPageSort | "";
type SortOption = { value: Sort; label: string };

const CODE_SORTS: readonly SortOption[] = [
  { value: "", label: "Most played" },
  { value: "name_asc", label: "Name" },
  { value: "mv_asc", label: "Mana value" },
  { value: "price_asc", label: "Price, low to high" },
  { value: "price_desc", label: "Price, high to low" },
];
/** Commanders found by code come in the order of the decks they lead. */
const COMMANDER_CODE_SORTS: readonly SortOption[] = [{ value: "", label: "Most built" }, ...CODE_SORTS.slice(1)];
/** A name keeps to the orders that leave typo matching in place. */
const NAME_SORTS: readonly SortOption[] = [
  { value: "", label: "Best match" },
  { value: "name_asc", label: "A to Z" },
  { value: "name_desc", label: "Z to A" },
];

type Loaded =
  | { key: string; error: string }
  | {
      key: string;
      hits: CardSearchHit[];
      total: number | null;
      notes: string[];
      /** Rows asked for so far: where the next page starts. */
      asked: number;
      /** The last page came back whole, which is all there is to go on without a total. */
      full: boolean;
    };

/**
 * The results of a header search (`/search?q=`), names or codes: what was searched in words, what was left out and
 * why, and the cards a page at a time, as images or a list. `for=commander` keeps to cards that can lead a deck, each
 * with its own Build.
 */
export function SearchResults() {
  const params = useSearchParams();
  const router = useRouter();
  const written = (params.get("q") ?? "").trim();
  // An address can hold more than a search takes: whole words are sent, and the parser says what was left out.
  const q = wholeWords(written, MAX_CODE_SEARCH_CHARS);
  const forCommander = params.get(SEARCH_FOR_PARAM) === SEARCH_FOR_COMMANDER;
  const parsed = parseSearch(written);
  const isCode = parsed.kind === "query";
  const sorts = !isCode ? NAME_SORTS : forCommander ? COMMANDER_CODE_SORTS : CODE_SORTS;
  const sort = sorts.find((option) => option.value === params.get("sort"))?.value ?? "";
  const searchable = q.length >= MIN_QUERY && !(parsed.kind === "query" && !parsed.tree);

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [more, setMore] = useState<"idle" | "loading" | "failed">("idle");
  const [attempt, setAttempt] = useState(0);
  const [codesOpen, setCodesOpen] = useState(false);
  const [view, setView] = useDeckView("search");
  const box = useRef<HTMLInputElement>(null);
  // Only a search that reads prices is another search at another store.
  const store = priceSearchStore(q, sort || undefined, useRequestStore());
  const key = JSON.stringify([q, sort, forCommander, attempt, store]);
  /** The search on screen, so a later page of an earlier one is dropped. */
  const onScreen = useRef(key);
  /** The search whose results are held. */
  const answered = useRef<string | null>(null);

  const request = (offset: number): CardSearchPageInput => ({
    q,
    offset,
    limit: SEARCH_PAGE_SIZE,
    ...(sort ? { sort } : {}),
    ...(forCommander ? { commanderEligible: true } : {}),
    ...(store ? { store } : {}),
  });

  useEffect(() => {
    onScreen.current = key;
    // Coming Back runs this again over the results still held: asking again would drop the pages loaded with More.
    if (!searchable || answered.current === key) return;
    const controller = new AbortController();
    void getApis()
      .catalog.searchPage(request(0), { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setMore("idle");
        if (!result.ok) return setLoaded({ key, error: result.error.message });
        answered.current = key;
        const { cards, total, notes } = result.data;
        setLoaded({ key, hits: cards, total, notes, asked: SEARCH_PAGE_SIZE, full: cards.length === SEARCH_PAGE_SIZE });
      });
    return () => controller.abort();
    // The key holds everything the request is built from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, searchable]);

  const current = searchable && loaded?.key === key ? loaded : null;
  const results = current && !("error" in current) ? current : null;
  const hasMore = results !== null && (results.total !== null ? results.asked < results.total : results.full);

  async function loadMore() {
    if (!results) return;
    setMore("loading");
    const result = await getApis().catalog.searchPage(request(results.asked));
    if (onScreen.current !== key) return;
    if (!result.ok) return setMore("failed");
    setMore("idle");
    const shown = new Set(results.hits.map((hit) => hit.card.id));
    setLoaded({
      ...results,
      // A commander search drops Backgrounds from a larger page, so a later page can start a few cards early.
      hits: [...results.hits, ...result.data.cards.filter((hit) => !shown.has(hit.card.id))],
      asked: results.asked + SEARCH_PAGE_SIZE,
      full: result.data.cards.length === SEARCH_PAGE_SIZE,
    });
  }

  const ignored = parsed.kind === "query" ? parsed.ignored : [];
  const notes = results?.notes ?? [];
  const sentence = parsed.kind === "query" ? parsed.sentence : "";
  const total = results?.total ?? null;
  // None found is said once, where the cards would be.
  const found = !total ? "" : `${total.toLocaleString("en-US")} ${total === 1 ? "card" : "cards"}`;
  const search = (text: string) => router.push(searchHref(text, { forCommander }));

  return (
    <div className={SHEET_STACK}>
      <Sheet aria-labelledby="search-heading" className="flex flex-col gap-3">
        <h1 id="search-heading" className={PAGE_TITLE}>
          {forCommander ? "Find a commander" : "Search"}
        </h1>
        <SearchForm key={q} initial={q} inputRef={box} onSearch={search} onCodes={() => setCodesOpen(true)} />
        <SearchNotes ignored={ignored} notes={notes} />
        {(found || sentence) && (
          <p role="status" className="text-sm">
            {found && <strong className="mr-2">{found}</strong>}
            {sentence}
          </p>
        )}
      </Sheet>

      {q === "" ? (
        <Sheet aria-labelledby="codes-heading" className="flex flex-col gap-2">
          <h2 id="codes-heading" className={SECTION_TITLE}>
            Search codes
          </h2>
          <SearchExamples page onPick={search} />
        </Sheet>
      ) : (
        <Sheet as="div" className="flex flex-col gap-4">
          {!searchable ? (
            <NoResults
              message={q.length < MIN_QUERY ? "Type at least 2 letters." : "Nothing to search for."}
              onEdit={() => box.current?.focus()}
              onCodes={() => setCodesOpen(true)}
            />
          ) : !current ? (
            <PageLoading shape="grid" view="search" inSheet label="Searching cards" />
          ) : "error" in current ? (
            <div className="flex flex-col items-start gap-2">
              <Alert variant="destructive">{current.error}</Alert>
              <Button type="button" variant="outline" size="lg" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            </div>
          ) : current.hits.length === 0 ? (
            <NoResults
              message={isCode ? "No cards match." : `No cards match “${q}”.`}
              onEdit={() => box.current?.focus()}
              onCodes={() => setCodesOpen(true)}
            />
          ) : (
            <>
              <div className="flex items-end justify-between gap-2">
                <DeckViewToggle view={view} onChange={setView} />
                <SortChoice options={sorts} sort={sort} onChange={(next) => router.replace(searchHref(q, { sort: next, forCommander }))} />
              </div>
              <Cards hits={current.hits} view={view} forCommander={forCommander} priced={sort === "price_asc" || sort === "price_desc"} />
              {hasMore &&
                (current.asked <= MAX_SEARCH_OFFSET ? (
                  <div className="flex flex-col items-center gap-2">
                    {more === "failed" && <Alert variant="destructive">{"Couldn't load more cards."}</Alert>}
                    <Button type="button" variant="outline" size="lg" disabled={more === "loading"} onClick={() => void loadMore()}>
                      {more === "loading" ? "Loading…" : "More cards"}
                    </Button>
                  </div>
                ) : (
                  <p className="text-center text-sm">Narrow the search to see the rest.</p>
                ))}
            </>
          )}
        </Sheet>
      )}

      <SearchCodesDialog open={codesOpen} onOpenChange={setCodesOpen} onPick={search} />
    </div>
  );
}

/** `text` cut to `max` characters at a word's end. */
function wholeWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  return cut.slice(0, space > 0 ? space : max).trim();
}

function SearchForm({
  initial,
  inputRef,
  onSearch,
  onCodes,
}: {
  initial: string;
  inputRef: RefObject<HTMLInputElement | null>;
  onSearch: (text: string) => void;
  onCodes: () => void;
}) {
  const [text, setText] = useState(initial);
  function submit(event: FormEvent) {
    event.preventDefault();
    inputRef.current?.blur();
    onSearch(text.trim());
  }
  return (
    <form role="search" onSubmit={submit} className="flex items-center gap-2">
      <Input
        ref={inputRef}
        type="search"
        aria-label="Search cards"
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={MAX_CODE_SEARCH_CHARS}
        placeholder="Card name or code"
        enterKeyHint="search"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className="h-11 min-w-0 flex-1 text-base"
      />
      <Button type="submit" variant="outline" size="icon-xl" aria-label="Search">
        <Search aria-hidden />
      </Button>
      <Button type="button" variant="ghost" size="icon-xl" aria-label="Search codes" onClick={onCodes}>
        <CircleHelp aria-hidden />
      </Button>
    </form>
  );
}

function NoResults({ message, onEdit, onCodes }: { message: string; onEdit: () => void; onCodes: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <p role="status">{message}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="lg" onClick={onEdit}>
          Edit search
        </Button>
        <Button type="button" variant="ghost" size="lg" onClick={onCodes}>
          Search codes
        </Button>
      </div>
    </div>
  );
}

function SortChoice({ options, sort, onChange }: { options: readonly SortOption[]; sort: Sort; onChange: (sort: Sort) => void }) {
  const label = options.find((option) => option.value === sort)?.label ?? options[0]?.label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" aria-label={`Sort cards: ${label}`} className={LABELLED_ICON}>
          <Funnel aria-hidden />
          Sort
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={sort} onValueChange={(value) => onChange(options.find((o) => o.value === value)?.value ?? "")}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A card's page; a commander's commander page where it has one. */
const pageOf = ({ card, hasCommanderPage }: CardSearchHit, forCommander: boolean): Route =>
  forCommander && hasCommanderPage ? (`/commander/${card.slug}` as Route) : (`/card/${card.slug}` as Route);

function BuildLink({ hit, className }: { hit: CardSearchHit; className?: string }) {
  return (
    <Link
      href={buildCommanderHref(hit.card.slug)}
      aria-label={`Build ${displayName(hit.card)}`}
      className={cn(buttonVariants({ variant: "outline", size: "lg" }), className)}
    >
      Build
    </Link>
  );
}

function Cards({
  hits,
  view,
  forCommander,
  priced,
}: {
  hits: readonly CardSearchHit[];
  view: "images" | "plates";
  forCommander: boolean;
  /** Sorted by price, so each card shows its own. */
  priced: boolean;
}) {
  const price = ({ card }: CardSearchHit, className: string) => <PriceTag price={card.price} cardId={card.id} className={className} />;
  if (view === "plates") {
    return (
      <ul aria-label="Cards found" className={PLATE_COLUMNS}>
        {hits.map((hit) => (
          <CardPlate
            key={hit.card.id}
            card={hit.card}
            quantity={1}
            href={pageOf(hit, forCommander)}
            {...(priced || forCommander
              ? {
                  trailing: (
                    <>
                      {priced && price(hit, "mx-1 text-xs whitespace-nowrap text-muted-foreground")}
                      {forCommander && <BuildLink hit={hit} />}
                    </>
                  ),
                }
              : {})}
          />
        ))}
      </ul>
    );
  }
  const items = hits.map((hit): PocketItem => ({
    card: hit.card,
    href: pageOf(hit, forCommander),
    ...(priced || forCommander
      ? {
          footer: (
            <>
              {priced && price(hit, "block w-fit")}
              {forCommander && <BuildLink hit={hit} className="mt-1 w-full" />}
            </>
          ),
        }
      : {}),
  }));
  return <PocketGrid deferFaces zoomable={!forCommander} label="Cards found" items={items} />;
}
