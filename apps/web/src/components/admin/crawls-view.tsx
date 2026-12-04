"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { AlertTriangle, ChevronDown, ExternalLink, Layers, Search } from "lucide-react";
import { cn } from "cn";
import type {
  AdminCrawledDeck,
  AdminCrawledDeckCard,
  AdminCrawledDeckPage,
  AdminCrawledDeckSource,
  AdminCrawlSource,
  AdminTopdeckOverview,
} from "@/lib/admin/types";
import type { AdminDataProvider } from "./data-provider";
import { useOffsetPages } from "./paged";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TEXT_LINK, TOGGLE_OFF, TOGGLE_ON } from "@/lib/constants";
import { ErrorText } from "@/components/ui/error-text";

/** Typing waits this long before asking again, so a word is one request rather than one per letter. */
const SEARCH_DEBOUNCE_MS = 350;
/** Placeholder columns while the crawl sources load. */
const SOURCE_SKELETONS = 2;
/** How long the whole list takes to arrive, spread across its rows. Past this a stagger reads as lag, not motion. */
const STAGGER_TOTAL_S = 0.24;
/** A source's column: the sources sit side by side on the screen's sheet, ruled off from each other, never as tiles. */
const SOURCE_COLUMN = "flex min-w-0 flex-col gap-3 py-3 sm:px-4 sm:first:pl-0 sm:last:pr-0";
/** Rows past this one appear together: a stagger only says "these arrived" for the few the eye can follow. */
const STAGGER_ROWS = 12;

/** Every source the crawled decks can come from (the `crawl.decks` view), each with its name as written. */
const SOURCE_LABEL: Record<AdminCrawledDeckSource, string> = { archidekt: "Archidekt", moxfield: "Moxfield", topdeck: "TopDeck" };
type SourceFilter = AdminCrawledDeckSource | "all";
const TOPDECK_URL = "https://topdeck.gg";

/**
 * The sources worth a filter: each crawl source that is on or has decks, and TopDeck on the same rule. A source
 * switched off with nothing crawled (Moxfield, behind Cloudflare) has nothing to filter to.
 */
function filterSources(crawl: AdminCrawlSource[] | undefined, topdeck: AdminTopdeckOverview | undefined): AdminCrawledDeckSource[] {
  const shown = (crawl ?? [])
    .filter((s) => (!s.disabled || s.decks > 0) && s.source in SOURCE_LABEL)
    .map((s) => s.source as AdminCrawledDeckSource);
  if (topdeck && (topdeck.disabledReason === null || topdeck.rawDecks > 0)) shown.push("topdeck");
  return shown;
}

/** The deck's page on the site it came from, so a row can be checked against the original in one click. */
function deckUrl(source: string, id: string): string | null {
  if (source === "archidekt") return `https://archidekt.com/decks/${id}`;
  if (source === "moxfield") return `https://moxfield.com/decks/${id}`;
  return null;
}

export function ago(iso: string | null): string {
  if (!iso) return "never";
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  // Each step: how many of the current unit make the next one, and that next unit's letter.
  const steps: [number, string][] = [
    [60, "m"],
    [60, "h"],
    [24, "d"],
    [365, "y"],
  ];
  let value = seconds;
  let unit = "s";
  for (const [size, next] of steps) {
    if (value < size) break;
    value /= size;
    unit = next;
  }
  return `${Math.floor(value)}${unit} ago`;
}

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/**
 * A running crawl's progress in one line: how far it has got and when it last said so. A last sign of life that keeps
 * getting older is how a stuck crawl shows here before the next run's sweep closes it.
 */
export function crawlProgressLine(run: NonNullable<AdminCrawlSource["lastRun"]>): string {
  const seen = run.progressAt ? `last progress ${ago(run.progressAt)}` : "no progress yet";
  return `Running · ${plural(run.commandersVisited, "commander")} · ${plural(run.decksWritten, "deck")} written · ${seen}`;
}

/** A source's state in the job colours: add for a healthy run, cut for a failed or stopped one. */
function stateTone(state: string | undefined, disabled: boolean): string {
  if (disabled) return "text-cut";
  if (state === "failed") return "text-cut";
  if (state === "succeeded") return "text-add";
  return "text-muted-foreground";
}

function SourceCard({ source, index }: { source: AdminCrawlSource; index: number }) {
  const reduce = useReducedMotion();
  const running = source.runningRunId !== null;
  // The overview's last run is the newest row; while a claim is held that is the run doing the work.
  const live = running && source.lastRun?.id === source.runningRunId ? source.lastRun : null;
  return (
    <motion.li
      initial={reduce ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: reduce ? 0 : index * 0.06, duration: 0.3, ease: "easeOut" }}
      className={SOURCE_COLUMN}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-heading text-lg leading-none font-semibold capitalize">{source.source}</h2>
        <span className="flex items-center gap-1.5 text-xs font-semibold">
          {running && (
            // A claim is held right now. The pulse is the one thing on this page that says "still happening".
            <motion.span
              aria-hidden
              animate={reduce ? {} : { opacity: [1, 0.35, 1] }}
              transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
              className="size-2 rounded-full bg-success"
            />
          )}
          <span className={cn(stateTone(source.lastRun?.state, source.disabled))}>
            {source.disabled ? "disabled" : running ? "running" : (source.lastRun?.state ?? "never run")}
          </span>
        </span>
      </div>

      <div className="flex items-baseline gap-2">
        <span className="font-heading text-2xl leading-none font-mono text-foreground">{source.decks.toLocaleString()}</span>
        <span className="text-sm text-muted-foreground">decks</span>
      </div>

      {live && <p className="text-sm text-foreground">{crawlProgressLine(live)}</p>}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Last deck</dt>
        <dd className="text-right font-mono">{ago(source.lastFetchedAt)}</dd>
        <dt className="text-muted-foreground">Last run</dt>
        <dd className="text-right font-mono">{source.lastRun ? ago(source.lastRun.startedAt) : "never"}</dd>
        {source.lastRun && (
          <>
            <dt className="text-muted-foreground">Written</dt>
            <dd className="text-right font-mono">{source.lastRun.decksWritten}</dd>
          </>
        )}
        {source.lastRun && source.lastRun.throttles > 0 && (
          <>
            <dt className="text-muted-foreground">Throttled</dt>
            <dd className="text-right font-mono">{source.lastRun.throttles}×</dd>
          </>
        )}
        {source.lastRun && source.lastRun.skippedMalformed > 0 && (
          <>
            <dt className="text-muted-foreground">Malformed</dt>
            <dd className="text-right font-mono">{source.lastRun.skippedMalformed}</dd>
          </>
        )}
      </dl>

      {/* A disabled source makes no requests until someone deliberately turns it back on, so say so loudly. */}
      {source.disabled && source.disabledReason && (
        <p className="flex items-start gap-1.5 rounded-lg border border-cut/40 bg-cut/5 px-2.5 py-2 text-xs text-cut">
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{source.disabledReason}</span>
        </p>
      )}
      {!source.disabled && source.lastRun?.error && (
        <p className="min-w-0 border-t border-seam pt-3 text-xs break-words text-muted-foreground">{source.lastRun.error}</p>
      )}
    </motion.li>
  );
}

function DeckRow({ deck, index }: { deck: AdminCrawledDeck; index: number }) {
  const reduce = useReducedMotion();
  const dataProvider = useDataProvider<AdminDataProvider>();
  const [open, setOpen] = useState(false);
  // Fetched once, on the first open: most rows are never opened, and a hundred cards a deck across a page of
  // twenty-five is the difference between a fast list and a slow one.
  const cardsQuery = useQuery({
    queryKey: ["admin", "crawled-deck-cards", deck.id],
    queryFn: () => dataProvider.getCrawledDeckCards(deck.id),
    enabled: open,
    staleTime: Infinity,
  });
  const cards: AdminCrawledDeckCard[] | null = cardsQuery.data ?? null;
  const problem = cardsQuery.isError ? cardsQuery.error.message : null;
  const url = deckUrl(deck.source, deck.sourceDeckId);

  function toggle() {
    setOpen((was) => !was);
  }

  return (
    <motion.li
      layout={!reduce}
      initial={reduce ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: reduce ? 0 : Math.min(index, STAGGER_ROWS) * (STAGGER_TOTAL_S / STAGGER_ROWS), duration: 0.25 }}
      className="overflow-hidden"
    >
      <div className="flex items-start gap-3 py-3">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-label={open ? `Hide the cards in ${deck.sourceDeckId}` : `Show the cards in ${deck.sourceDeckId}`}
          className="flex min-w-0 flex-1 items-start gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <motion.span
            aria-hidden
            animate={{ rotate: open ? 180 : 0 }}
            transition={{ duration: reduce ? 0 : 0.2 }}
            className="mt-0.5 text-muted-foreground"
          >
            <ChevronDown className="size-4" />
          </motion.span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">
              {deck.commanderNames.length > 0 ? deck.commanderNames.join(" and ") : "No commander resolved"}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <span className="font-mono">{deck.sourceDeckId}</span>
              <span className={cn("font-mono", deck.deckSize !== 100 && "text-cut")}>{deck.deckSize} cards</span>
              <span className="font-mono">{deck.distinctCards} distinct</span>
              <span className="font-mono">fetched {ago(deck.fetchedAt)}</span>
            </span>
          </span>
        </button>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer noopener"
            aria-label={`Open ${deck.sourceDeckId} on ${deck.source}`}
            className="mt-0.5 shrink-0 rounded-md p-1 text-primary transition-colors hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <ExternalLink aria-hidden className="size-4" />
          </a>
        )}
      </div>

      {/* The one animation that earns its place: the list grows out of the row rather than appearing over it. */}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="cards"
            initial={reduce ? false : { height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: "easeOut" }}
            className="overflow-hidden border-t border-seam"
          >
            <div className="py-3">
              {problem && <ErrorText className="text-xs">{problem}</ErrorText>}
              {!problem && cards === null && (
                <div className="flex flex-col gap-1.5" role="status" aria-label="Loading the cards">
                  {Array.from({ length: 6 }, (_, i) => (
                    <Skeleton key={i} className="h-4 w-full" />
                  ))}
                </div>
              )}
              {cards !== null && (
                <ul className="grid grid-cols-1 gap-x-6 gap-y-0.5 text-xs sm:grid-cols-2 lg:grid-cols-3">
                  {cards.map((card) => (
                    <li key={card.oracleId} className="flex min-w-0 items-baseline gap-2 py-0.5">
                      <span className="w-6 shrink-0 text-right font-mono text-muted-foreground">{card.quantity}</span>
                      {/* An oracle id the catalog has never heard of is exactly what this page exists to show. */}
                      <span className={cn("min-w-0 truncate", card.name === null && "font-mono text-cut")}>
                        {card.name ?? card.oracleId}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.li>
  );
}

/**
 * The crawled deck corpus, for platform admins.
 *
 * These are third-party decklists: aggregate-only everywhere else in the app, and reachable here only through the
 * `admin_*` functions, which check `auth.uid()` themselves. Nothing on this screen is cached and the route is noindex.
 *
 * It exists because the crawl could not be seen. Its health was diagnosable only from `pg_stat_statements` and a
 * container log, and whether the adapter parsed what it fetched was not knowable at all without reading the cards.
 */
export function CrawlsView() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const [source, setSource] = useState<SourceFilter>("all");
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const sources = useQuery({ queryKey: ["admin", "crawl-sources"], queryFn: () => dataProvider.getCrawlSources() });
  // The same read as the admin home's TopDeck section, so the two share it.
  const topdeck = useQuery({ queryKey: ["admin", "topdeck"], queryFn: () => dataProvider.getTopdeckOverview() });
  const filters = filterSources(sources.data, topdeck.data);
  const {
    query,
    rows: decks,
    total,
  } = useOffsetPages(
    ["admin", "crawled-decks", source, search],
    (offset) => dataProvider.getCrawledDecks(source === "all" ? null : source, search, offset),
    (page: AdminCrawledDeckPage) => page.decks,
  );

  // Typing waits for a pause before the list asks again, so a word is one request rather than one per letter.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  const problem = sources.isError ? sources.error.message : query.isError ? query.error.message : null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Deck crawls" />
      <p className="max-w-prose text-sm text-muted-foreground">
        What the crawlers have written into the corpus. These are other people&apos;s decklists: they feed play rates and nothing else, and
        this screen is the only place in the app that shows them.
      </p>
      {problem && <ErrorText>{problem}</ErrorText>}

      {/* The sources side by side, ruled off from each other and from the decks below: one sheet, no tiles. */}
      {sources.data === undefined ? (
        <div
          className="grid grid-cols-1 gap-4 border-t border-seam pt-3 sm:grid-cols-2"
          role="status"
          aria-label="Loading the crawl sources"
        >
          {Array.from({ length: SOURCE_SKELETONS }, (_, i) => (
            <Skeleton key={i} className="h-36 w-full" />
          ))}
        </div>
      ) : (
        <ul
          aria-label="Crawl sources"
          className="grid grid-cols-1 divide-y divide-seam border-t border-seam sm:grid-cols-2 sm:divide-x sm:divide-y-0"
        >
          {sources.data.map((s, i) => (
            <SourceCard key={s.source} source={s} index={i} />
          ))}
        </ul>
      )}

      <div className="flex min-w-0 flex-col gap-3 border-t border-seam pt-4">
        <h2 className="font-heading text-lg leading-none font-semibold">Decks</h2>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Source" className="flex gap-1">
            {(["all", ...filters] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={source === s}
                onClick={() => setSource(s)}
                className={cn(
                  "min-h-11 rounded-md px-3 text-sm font-normal transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-9",
                  source === s ? TOGGLE_ON : TOGGLE_OFF,
                )}
              >
                {s === "all" ? "All" : SOURCE_LABEL[s]}
              </button>
            ))}
          </div>
          <div className="relative min-w-0 flex-1 basis-full sm:max-w-xs sm:basis-auto">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              aria-label="Search decks"
              placeholder="Deck id or commander"
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="bg-sleeve pl-9 text-base sm:text-sm"
            />
          </div>
        </div>

        {(source === "topdeck" || decks?.some((d) => d.source === "topdeck")) && (
          <p className="text-xs text-muted-foreground">
            Tournament decklists from{" "}
            <a href={TOPDECK_URL} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
              TopDeck.gg
            </a>
            , for aggregate play rates only.
          </p>
        )}

        {total !== null && (
          <p aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
            {total.toLocaleString()} deck{total === 1 ? "" : "s"}
            {search !== "" && " matching"}
          </p>
        )}

        {decks === null && !query.isError && <Skeleton className="h-40 w-full" />}

        {decks !== null && decks.length === 0 && (
          <p className="flex items-center gap-2 border-t border-seam pt-4 text-sm text-muted-foreground">
            <Layers aria-hidden className="size-4" />
            {search === "" ? "Nothing has been crawled yet." : "No deck matches that."}
          </p>
        )}

        {decks !== null && decks.length > 0 && (
          <ul
            aria-label="Crawled decks"
            className={cn("flex flex-col divide-y divide-seam border-t border-seam transition-opacity", query.isFetching && "opacity-60")}
          >
            {decks.map((deck, i) => (
              <DeckRow key={deck.id} deck={deck} index={i} />
            ))}
          </ul>
        )}

        {query.hasNextPage && (
          <Button
            type="button"
            variant="outline"
            disabled={query.isFetchingNextPage}
            className="self-start"
            onClick={() => void query.fetchNextPage()}
          >
            More decks
          </Button>
        )}
      </div>
    </div>
  );
}
