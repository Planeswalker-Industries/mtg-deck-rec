"use client";

import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ExternalLink, Link as LinkIcon } from "lucide-react";
import { cn } from "cn";
import { crawlDuty } from "@mtg/core/worker";
import { COMMANDER_DECK_SIZE } from "@mtg/core/commander";
import {
  MAX_ADMIN_SEARCH_CHARS,
  type AdminCrawlSource,
  type AdminCrawledDeck,
  type AdminCrawledDeckPage,
  type AdminCrawledDeckSource,
  type AdminTopdeckOverview,
} from "@/lib/admin/types";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCAL_TITLE, FOCUS_RING, TEXT_LINK } from "@/lib/constants";
import { adminApi } from "./api";
import { Board, Nothing } from "./console/board";
import { Confirm } from "./console/confirm";
import { SearchBox } from "./console/fields";
import { useNotice } from "./console/notices";
import { ConsolePage } from "./console/page";
import { Facts, ListAndSheet, RecordSheet } from "./console/record-sheet";
import { Status } from "./console/status";
import { ConsoleTable, type Column } from "./console/table";
import { ago, capital, elapsed, when } from "./format";
import { SOURCE_JOB, SOURCE_NAME, isFine, isLive, nextInWords, runState } from "./jobs";
import { useOffsetPages } from "./paged";
import { TOPDECK_QUERY, askedAt, crawlStuck, usePipeline, type Pipeline } from "./pipeline";
import { RunNow } from "./run-now";
import { SwitchOn } from "./switch-on";

const SOURCE_LABEL: Record<AdminCrawledDeckSource, string> = { archidekt: "Archidekt", topdeck: "TopDeck.gg" };
const SOURCE_URL: Record<AdminCrawledDeckSource, string> = { archidekt: "https://archidekt.com", topdeck: "https://topdeck.gg" };
type SourceFilter = AdminCrawledDeckSource | "all";

/** The deck's page on the site it came from, so a row can be checked against the original in one press. */
const deckUrl = (deck: AdminCrawledDeck) => (deck.source === "archidekt" ? `${SOURCE_URL.archidekt}/decks/${deck.sourceDeckId}` : null);

/**
 * Where the corpus's decks come from: the Archidekt crawl and TopDeck's tournaments, each with its state and what can be
 * done with it, then the other sources a refusal can switch off, over the decks themselves. Those are other people's
 * decklists: they feed play rates and nothing else, and this is the only place in the app that shows them.
 */
export function SourcesView() {
  const pipeline = usePipeline();
  const { id } = useParams();
  return (
    <ConsolePage title="Deck sources" record={Boolean(id)}>
      {pipeline.error && (
        <Board>
          <ErrorText>{pipeline.error.message}</ErrorText>
        </Board>
      )}
      <div className={cn("grid min-w-0 items-stretch gap-3 sm:gap-4 lg:grid-cols-2", id && "max-lg:hidden")}>
        {pipeline.sources.isPending && <Skeleton className="h-64 w-full" role="status" aria-label="Loading the sources" />}
        {pipeline.sources.data?.map((source) => (
          <CrawlBoard key={source.source} source={source} pipeline={pipeline} />
        ))}
        {pipeline.topdeck.data && <TopdeckBoard overview={pipeline.topdeck.data} pipeline={pipeline} />}
        {pipeline.schedule.data && pipeline.latest.data && <OtherSources pipeline={pipeline} />}
      </div>
      <Decks />
    </ConsolePage>
  );
}

const Reading = ({ value, unit }: { value: number; unit: string }) => (
  <p className="flex items-baseline gap-2">
    <span className="font-mono text-2xl leading-tight">{value.toLocaleString()}</span>
    <span className="text-muted-foreground">{unit}</span>
  </p>
);

const SourceName = ({ source }: { source: AdminCrawledDeckSource }) => (
  <a
    href={SOURCE_URL[source]}
    target="_blank"
    rel="noopener noreferrer"
    className={cn(FOCUS_RING, "inline-flex items-center gap-2 hover:underline")}
  >
    {SOURCE_LABEL[source]}
    <ExternalLink aria-hidden className="size-4 text-primary" />
    <span className="sr-only">(opens in a new tab)</span>
  </a>
);

const Refused = ({ children }: { children: ReactNode }) => (
  <Alert variant="destructive" role="note">
    <AlertDescription className="break-words">{children}</AlertDescription>
  </Alert>
);

function CrawlBoard({ source, pipeline }: { source: AdminCrawlSource; pipeline: Pipeline }) {
  const { schedule, sources, next, now } = pipeline;
  const off = pipeline.off.find((o) => o.source === source.source);
  const stuck = crawlStuck(source, sources.dataUpdatedAt);
  const running = source.runningRunId !== null && !stuck;
  const last = source.lastRun;
  const duty = crawlDuty(source.source);
  const upNext = next?.crawls[source.source];
  return (
    <Board
      title={<SourceName source={source.source as AdminCrawledDeckSource} />}
      tools={
        source.disabled ? (
          <Status tone="bad">Switched off</Status>
        ) : stuck ? (
          <Status tone="warn">Stuck for {elapsed(source.claimedAt!)}</Status>
        ) : running ? (
          <Status tone="live">Running</Status>
        ) : last?.state === "failed" ? (
          <Status tone="warn">Last run failed</Status>
        ) : (
          <Status tone="ok" quiet>
            Idle
          </Status>
        )
      }
    >
      <Reading value={source.decks} unit="decks crawled" />
      {source.disabled && source.disabledReason && <Refused>{source.disabledReason}</Refused>}
      <Facts
        columns="two"
        facts={[
          ["Newest deck", ago(source.lastFetchedAt)],
          !source.disabled && ["Next run", running ? "After this one" : upNext ? nextInWords(upNext, now) : "Not scheduled"],
          last !== null && [
            running ? "Started" : "Last run",
            `${when(last.startedAt)}${running || !last.finishedAt ? "" : `, ${last.state}`}`,
          ],
          last !== null && ["Commanders visited", last.commandersVisited.toLocaleString()],
          last !== null && ["Decks written", last.decksWritten.toLocaleString()],
          last !== null && running && ["Last progress", ago(last.progressAt)],
          last !== null && last.throttles > 0 && ["Asked to slow down", `${last.throttles.toLocaleString()} times`],
          last !== null && last.skippedMalformed > 0 && ["Skipped, unreadable", last.skippedMalformed.toLocaleString()],
        ]}
      />
      {last?.error && <p className="line-clamp-3 text-sm break-words text-muted-foreground">{last.error}</p>}
      {(off || (!source.disabled && !running)) && (
        <div className="mt-auto">
          {off ? <SwitchOn off={off} now={now} /> : <RunNow duty={duty} asked={askedAt(schedule.data, duty) !== null} strong />}
        </div>
      )}
    </Board>
  );
}

/**
 * TopDeck's tournament decks, and the switch that lets them reach recommendations. Off, every stats job skips them, so
 * they change nothing a visitor sees; on, the commanders they lead are recounted at the worker's next collation.
 */
function TopdeckBoard({ overview, pipeline }: { overview: AdminTopdeckOverview; pipeline: Pipeline }) {
  const queries = useQueryClient();
  const say = useNotice();
  const [asking, setAsking] = useState(false);
  const { schedule, next, now } = pipeline;
  const off = pipeline.off.find((o) => o.source === "topdeck");
  const turningOn = !overview.counted;
  const toggle = useMutation({
    mutationFn: () => adminApi.setTopdeckCounted(turningOn),
    onSuccess: (saved) => {
      queries.setQueryData(TOPDECK_QUERY, saved);
      setAsking(false);
      say({ text: saved.counted ? "Counted from the next collation." : "Left out from the next collation." });
    },
  });
  const last = overview.lastRun;
  return (
    <Board
      title={<SourceName source="topdeck" />}
      tools={
        overview.disabledReason ? (
          <Status tone="bad">Switched off</Status>
        ) : last?.status === "failed" ? (
          <Status tone="bad">Last fetch failed</Status>
        ) : (
          <Status tone={overview.counted ? "ok" : "off"} quiet={!overview.counted}>
            {overview.counted ? "Counted" : "Not counted"}
          </Status>
        )
      }
    >
      <Reading value={overview.rawDecks} unit={`decks from ${overview.tournaments.toLocaleString()} tournaments`} />
      {overview.disabledReason && <Refused>{overview.disabledReason}</Refused>}
      <Facts
        columns="two"
        facts={[
          ["Newest event", ago(overview.newestTournamentAt)],
          !overview.disabledReason && ["Next fetch", next ? nextInWords(next.duties.topdeck, now) : "Not scheduled"],
          ["Last fetch", last ? `${when(last.startedAt)}, ${last.decksWritten.toLocaleString()} written` : "Never"],
          ["In the corpus", overview.corpusDecks.toLocaleString()],
          ["Commanders led", overview.commanders.toLocaleString()],
          ["Lists with unknown cards", overview.unresolved.toLocaleString()],
        ]}
      />
      {last?.error && <p className="line-clamp-3 text-sm break-words text-muted-foreground">{last.error}</p>}
      <div className="mt-auto flex flex-wrap gap-2">
        {off ? <SwitchOn off={off} now={now} /> : <RunNow duty="topdeck" asked={askedAt(schedule.data, "topdeck") !== null} strong />}
        <Button type="button" variant="ghost" size="lg" onClick={() => setAsking(true)}>
          {overview.counted ? "Stop counting" : "Count in recommendations"}
        </Button>
      </div>
      <Confirm
        open={asking}
        onClose={() => setAsking(false)}
        title={turningOn ? "Count TopDeck decks?" : "Stop counting TopDeck decks?"}
        description={
          turningOn
            ? `Recommendations for ${overview.commanders.toLocaleString()} commanders will count ${overview.corpusDecks.toLocaleString()} tournament decks in play rates and card pairs, from the worker's next collation. Only after the evaluation passes them.`
            : "Recommendations stop counting TopDeck decks from the worker's next collation. The decks stay stored."
        }
        action={turningOn ? "Count them" : "Stop counting"}
        pending={toggle.isPending}
        error={toggle.error?.message}
        onConfirm={() => toggle.mutate()}
      />
    </Board>
  );
}

const OTHER_SOURCES = ["edhrec", "manapool", "cardkingdom"] as const;

/** The sources that aren't decks: EDHREC's commander pages and the stores' price lists, a line each. */
function OtherSources({ pipeline }: { pipeline: Pipeline }) {
  const { schedule, latest, now } = pipeline;
  return (
    <Board title="Other sources" className="lg:col-span-2">
      <ul className="divide-y divide-seam border-t border-seam">
        {OTHER_SOURCES.map((source) => {
          const run = latest.data?.find((r) => r.job === SOURCE_JOB[source]);
          const off = pipeline.off.find((o) => o.source === source);
          const running = run !== undefined && isLive(run, latest.dataUpdatedAt);
          const { tone, label } = off
            ? { tone: "bad" as const, label: "Switched off" }
            : run
              ? runState(run)
              : { tone: "off" as const, label: "Never run" };
          return (
            <li key={source} className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 py-2">
              <span className="min-w-28 font-semibold">{SOURCE_NAME[source]}</span>
              <Status tone={tone} quiet={!off && (!run || isFine(run))}>
                {label}
              </Status>
              {run && (
                <Link to={`/sync-runs/${run.id}/show`} className={cn(TEXT_LINK, "inline-flex min-h-11 items-center text-sm sm:min-h-0")}>
                  Last run {ago(run.startedAt)}
                </Link>
              )}
              {/* On a phone the reason comes first: the button falls to its own line there. */}
              <div className={cn("ml-auto", off && "max-sm:order-1")}>
                {off ? (
                  <SwitchOn off={off} now={now} />
                ) : (
                  source === "edhrec" && !running && <RunNow duty="edhrec" asked={askedAt(schedule.data, "edhrec") !== null} />
                )}
              </div>
              {off && <p className="basis-full text-sm break-words text-destructive">{off.reason}</p>}
            </li>
          );
        })}
      </ul>
    </Board>
  );
}

const nameOf = (deck: AdminCrawledDeck) => deck.commanderNames.join(" and ") || "No commander found";
const COLUMNS: readonly Column<AdminCrawledDeck, never>[] = [
  { key: "commander", label: "Commander", render: (deck) => <span className="font-semibold text-primary">{nameOf(deck)}</span> },
  {
    key: "size",
    label: "Cards",
    figure: true,
    render: (deck) => (
      <span className={cn("font-mono", deck.deckSize !== COMMANDER_DECK_SIZE && "font-semibold text-warning")}>{deck.deckSize}</span>
    ),
  },
  { key: "distinct", label: "Different", figure: true, render: (deck) => <span className="font-mono">{deck.distinctCards}</span> },
  { key: "source", label: "From", render: (deck) => SOURCE_LABEL[deck.source as AdminCrawledDeckSource] ?? capital(deck.source) },
  { key: "updated", label: "Updated", figure: true, render: (deck) => ago(deck.lastUpdatedAt) },
  { key: "fetched", label: "Fetched", figure: true, render: (deck) => ago(deck.fetchedAt) },
];

function Decks() {
  const navigate = useNavigate();
  const { id } = useParams();
  const [source, setSource] = useState<SourceFilter>("all");
  const [search, setSearch] = useState("");
  const { query, rows: decks } = useOffsetPages(
    ["admin", "crawled-decks", source, search],
    (offset) => adminApi.getCrawledDecks(source === "all" ? null : source, search, offset),
    (page: AdminCrawledDeckPage) => page.decks,
  );
  const open = id ? decks?.find((deck) => deck.id === Number(id)) : undefined;
  return (
    <ListAndSheet
      split="narrow"
      list={
        <Board
          flush
          title="Decks"
          tools={
            <>
              <SearchBox
                label="Search decks"
                placeholder="Deck id or commander"
                maxLength={MAX_ADMIN_SEARCH_CHARS}
                value={search}
                onSearch={setSearch}
              />
              <SegmentedControl<SourceFilter>
                label="Source"
                options={[
                  { value: "all", label: "All" },
                  { value: "archidekt", label: SOURCE_LABEL.archidekt },
                  { value: "topdeck", label: SOURCE_LABEL.topdeck },
                ]}
                value={source}
                onChange={setSource}
              />
            </>
          }
        >
          {query.isError ? (
            <ErrorText className="p-5">{query.error.message}</ErrorText>
          ) : (
            <ConsoleTable
              label="Crawled decks"
              columns={open ? COLUMNS.slice(0, 4) : COLUMNS}
              rows={decks}
              rowKey={(deck) => deck.id}
              openKey={open?.id}
              onOpen={(deck) => void navigate(`/crawls/${deck.id}`)}
              busy={query.isFetching && !query.isFetchingNextPage}
              empty={<Nothing>{search ? "No deck matches that." : "Nothing has been crawled yet."}</Nothing>}
            />
          )}
          {query.hasNextPage && (
            <Button
              type="button"
              variant="ghost"
              className="h-12 rounded-none border-t border-seam"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              More decks
            </Button>
          )}
        </Board>
      }
      sheet={
        open ? (
          <DeckSheet key={open.id} deck={open} onClose={() => void navigate("/crawls")} />
        ) : (
          id &&
          decks && (
            <RecordSheet label="Deck" listName="Decks" onClose={() => void navigate("/crawls")}>
              <p>That deck isn&apos;t among the ones listed. Search for its commander or its id on the site it came from.</p>
            </RecordSheet>
          )
        )
      }
    />
  );
}

function DeckSheet({ deck, onClose }: { deck: AdminCrawledDeck; onClose: () => void }) {
  const cards = useQuery({
    queryKey: ["admin", "crawled-deck-cards", deck.id],
    queryFn: () => adminApi.getCrawledDeckCards(deck.id),
    staleTime: Infinity,
  });
  const url = deckUrl(deck);
  return (
    <RecordSheet label={nameOf(deck)} listName="Decks" onClose={onClose}>
      <div className="flex min-w-0 flex-col gap-4">
        <h2 className={FOCAL_TITLE}>{nameOf(deck)}</h2>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer noopener"
            className={cn(buttonVariants({ variant: "outline", size: "lg" }), "self-start")}
          >
            <LinkIcon aria-hidden />
            Open on {SOURCE_LABEL[deck.source as AdminCrawledDeckSource]}
          </a>
        )}
        <Facts
          columns="two"
          facts={[
            ["Cards", `${deck.deckSize}, ${deck.distinctCards} different`],
            [
              "Deck id",
              <span key="i" className="font-mono text-sm break-all">
                {deck.sourceDeckId}
              </span>,
            ],
            ["Updated there", when(deck.lastUpdatedAt)],
            ["Fetched", when(deck.fetchedAt)],
          ]}
        />
        {deck.source === "topdeck" && (
          <p className="text-sm text-muted-foreground">
            From{" "}
            <a href={SOURCE_URL.topdeck} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
              TopDeck.gg
            </a>
            , for aggregate play rates only.
          </p>
        )}
        {cards.isError && <ErrorText>{cards.error.message}</ErrorText>}
        {cards.isPending && <Skeleton className="h-64 w-full" role="status" aria-label="Loading the cards" />}
        {cards.data && (
          <ul aria-label="Cards" className="divide-y divide-seam text-sm">
            {cards.data.map((card) => (
              <li key={card.oracleId} className="flex items-baseline gap-3 py-1">
                <span className="w-6 shrink-0 text-right font-mono text-muted-foreground">{card.quantity}</span>
                {/* An oracle id the catalog has never heard of is exactly what this screen exists to show. */}
                <span className={cn("min-w-0 break-words", card.name === null && "font-mono text-destructive")}>
                  {card.name ?? `Unknown card ${card.oracleId}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </RecordSheet>
  );
}
