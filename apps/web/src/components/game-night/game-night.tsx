"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import Link from "next/link";
import { cn } from "cn";
import type { Bracket, CommanderMatch } from "@mtg/core/contract";
import { basicsNeeded, TABLE_SEATS, type TableSeats } from "@mtg/core/collection";
import type { CollectionSource } from "@/components/collection/use-collection-source";
import { ShuffleDeck } from "@/components/deck/shuffle-deck";
import { ExampleDeck } from "@/components/discover/example-deck";
import { useDiscover } from "@/components/discover/use-discover";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { PageHero } from "@/components/ui/page-hero";
import { ProgressBar } from "@/components/ui/progress-bar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { getApis } from "@/lib/api/client";
import { DISCOVER_HREF, GAME_NIGHT_HREF, LABEL_TITLE, PAGE_TITLE, SEAL_BUTTON, SEAL_OUTLINE_BUTTON } from "@/lib/constants";
import {
  GAME_NIGHT_BRACKET,
  RESUME_TABLE_PARAM,
  RESUME_TABLE_VALUE,
  signInToSaveTable,
  tableDeckSave,
  tableHref,
  takePendingTable,
  type TableDeck,
} from "@/lib/game-night";
import { BRACKETS, bracketLabel } from "@/lib/labels";
import { COLLECTION_VISTA } from "@/lib/landing-art";
import { countStep } from "@/lib/steps";
import { useIsClient } from "@/lib/use-is-client";
import { SeatDetails, SeatPicker, SeatsWaiting } from "./seat-picker";
import { useGameNight, type Candidate, type DealtDeck } from "./use-game-night";

const HEADING = "Game Night";
const PROMISE = "A full Commander deck for everyone at the table, dealt from the cards you own. Every deck can be built at once.";
const IMPORT_HREF = `/collection/import?next=${encodeURIComponent(GAME_NIGHT_HREF)}` as Route;
const MOST_SEATS: TableSeats = 4;
const FEWEST_SEATS = TABLE_SEATS[0];
const SEAT_OPTIONS = TABLE_SEATS.map((value) => ({ value, label: String(value) }));

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * Saves a table's decks one by one; a second try, or the return from sign-in, skips those already saved. A page left by
 * the router is hidden, not unmounted, and its effects are cleaned up then: that is when a save that is over lets go of
 * the page, so Back finds it usable and nothing flashes before the next page shows.
 */
function useSaveTable() {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const codes = useRef(new Map<TableDeck, string>());
  const codeOf = (deck: TableDeck) => codes.current.get(deck) ?? deck.code;
  useEffect(() => () => setSaving(false), []);

  const signIn = (decks: readonly TableDeck[]) =>
    router.push(
      signInToSaveTable(
        decks.map((deck) => {
          const code = codeOf(deck);
          return code ? { ...deck, code } : deck;
        }),
      ),
    );

  async function save(decks: readonly TableDeck[], signedIn = true) {
    // Asked before the first save: the database refuses a signed-out one without saying why.
    if (!signedIn) return signIn(decks);
    setSaving(true);
    setError(null);
    for (const [at, deck] of decks.entries()) {
      if (codeOf(deck)) continue;
      const result = await getApis().actions.saveDeck(tableDeckSave(deck));
      if (result.ok) codes.current.set(deck, result.data.code);
      else if (result.error.code === "UNAUTHENTICATED") return signIn(decks);
      else {
        // Those saved are in My decks already, whatever the player does next.
        setError(at > 0 ? `${at} of ${decks.length} decks saved. ${result.error.message}` : result.error.message);
        setSaving(false);
        return;
      }
    }
    countStep("game_night_saved");
    router.push(tableHref(decks.flatMap((deck) => codeOf(deck) ?? [])));
  }
  return { save, saving, error };
}

/**
 * Finishes the save a signed-out host asked for, once they come back signed in (`?resume=save`). Looked for each time the
 * page is shown, not once: signing in with the emailed code comes back to this same page, still mounted.
 */
function useResumedTable(save: (decks: readonly TableDeck[]) => Promise<void>) {
  const [pending, setPending] = useState<TableDeck[] | null>(null);
  const resume = useEffectEvent((table: TableDeck[]) => {
    setPending(table);
    void save(table);
  });
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get(RESUME_TABLE_PARAM) === RESUME_TABLE_VALUE) {
      window.history.replaceState(null, "", GAME_NIGHT_HREF);
      // Cleared as it is read, so an effect that runs twice saves once.
      const table = takePendingTable();
      if (table) void Promise.resolve().then(() => resume(table));
    }
    return () => setPending(null);
  }, []);
  return pending;
}

export function GameNight() {
  const { state, retry } = useDiscover();
  const table = useSaveTable();
  const resumed = useResumedTable(table.save);
  const client = useIsClient();
  if (resumed) {
    return (
      <PageHero id="game-night-heading" heading={HEADING} vista={COLLECTION_VISTA} slimArt landscapeArt>
        {table.error ? (
          <div className="flex flex-col items-start gap-3">
            <ErrorText>{table.error}</ErrorText>
            <Button type="button" size="lg" variant="outline" onClick={() => void table.save(resumed)}>
              Try again
            </Button>
          </div>
        ) : (
          <ShuffleDeck label="Saving your decks" />
        )}
      </PageHero>
    );
  }
  const matches = state.status === "ready" ? [...state.result.matches, ...state.result.built] : [];
  if (state.status === "ready" && matches.length >= FEWEST_SEATS) {
    return <Table key={state.key} matches={matches} source={state.source} table={table} />;
  }
  return (
    <PageHero id="game-night-heading" heading={HEADING} intro={<p>{PROMISE}</p>} vista={COLLECTION_VISTA} slimArt landscapeArt>
      {(state.status === "loading" || state.status === "moving") && client && <ShuffleDeck label="Looking through your collection" hold />}
      {state.status === "none" && (
        <div className="flex flex-col items-start gap-3">
          <Link href={IMPORT_HREF} className={cn(SEAL_BUTTON, "max-sm:w-full")}>
            Import your collection
          </Link>
        </div>
      )}
      {state.status === "error" && (
        <div className="flex flex-col items-start gap-3">
          <ErrorText>{state.message}</ErrorText>
          <Button type="button" size="lg" variant="outline" onClick={retry}>
            Try again
          </Button>
        </div>
      )}
      {state.status === "ready" && (
        <div className="flex flex-col items-start gap-3">
          <p>A table needs two commanders from your collection with enough decks to compare.</p>
          <Link href={IMPORT_HREF} className={cn(SEAL_BUTTON, "max-sm:w-full")}>
            Import more cards
          </Link>
        </div>
      )}
    </PageHero>
  );
}

function Table({
  matches,
  source,
  table,
}: {
  matches: readonly CommanderMatch[];
  source: CollectionSource;
  table: ReturnType<typeof useSaveTable>;
}) {
  const id = useId();
  const { state, deal, replace } = useGameNight(source, matches);
  const [seats, setSeats] = useState<TableSeats>(MOST_SEATS);
  const [bracket, setBracket] = useState<Bracket>(GAME_NIGHT_BRACKET);
  const [picked, setPicked] = useState<string | null>(null);
  const dealing = state.status === "dealing";
  // Changing a commander takes its own control off the page while the table is dealt again: focus comes back to the table.
  const tableRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === "ready" && document.activeElement === document.body) tableRef.current?.focus({ preventScroll: true });
  }, [state]);
  const decks = state.status === "ready" ? state.decks : [];
  const shown = decks.find((deck) => deck.key === picked) ?? decks[0];
  const dealt = decks.length > 0;
  const busy = dealing || table.saving;
  return (
    <div className={SHEET_STACK}>
      <Sheet padding="wide" aria-labelledby="game-night-heading" className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <h1 id="game-night-heading" className={PAGE_TITLE}>
            {HEADING}
          </h1>
          {!dealt && <p className="max-w-prose text-muted-foreground">{PROMISE}</p>}
        </div>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <div className="flex flex-col gap-1">
            <span className={LABEL_TITLE}>Players</span>
            <SegmentedControl label="Players" options={SEAT_OPTIONS} value={seats} onChange={setSeats} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-bracket`} className={LABEL_TITLE}>
              Bracket
            </label>
            <Select value={String(bracket)} onValueChange={(value) => setBracket(Number(value) as Bracket)}>
              <SelectTrigger id={`${id}-bracket`} aria-label="Bracket" className="h-11 min-w-40">
                <SelectValue>{bracketLabel[bracket]}</SelectValue>
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                {BRACKETS.map((b) => (
                  <SelectItem key={b} value={String(b)}>
                    {bracketLabel[b]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void deal(seats, bracket)}
            className={cn(dealt ? SEAL_OUTLINE_BUTTON : SEAL_BUTTON, "max-sm:w-full disabled:opacity-50 disabled:shadow-none")}
          >
            {dealt ? "Deal again" : "Deal the decks"}
          </button>
        </div>
        {(state.status === "error" || state.status === "ready") && state.message && <ErrorText>{state.message}</ErrorText>}
      </Sheet>
      {(dealing || state.status === "idle") && (
        <Sheet padding="wide" className="flex flex-col gap-4">
          <SeatsWaiting seats={seats} />
          {dealing && <ProgressBar label="Dealing the decks" value={null} />}
        </Sheet>
      )}
      {state.status === "ready" && !dealt && (
        <Sheet padding="wide" className="flex flex-col items-start gap-3">
          <p>
            Your collection can&apos;t fill a deck at this table yet
            {state.shortBy ? `: the closest is ${plural(state.shortBy, "card")} short` : ""}.
          </p>
          <Link href={DISCOVER_HREF as Route} className={SEAL_OUTLINE_BUTTON}>
            See what you can build
          </Link>
        </Sheet>
      )}
      {state.status === "ready" && shown && (
        <>
          <Sheet padding="wide">
            <div ref={tableRef} tabIndex={-1} role="group" aria-label="The table" className="flex flex-col gap-4 focus:outline-none">
              {decks.length < state.asked && (
                <p role="status">
                  Your collection fills {plural(decks.length, "deck")}
                  {state.shortBy ? `. Another would be ${plural(state.shortBy, "card")} short` : ""}.
                </p>
              )}
              <SeatPicker label="Decks at the table" seats={decks} picked={shown.key} onPick={setPicked} />
              <div className="flex flex-col gap-2 sm:items-center">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void table.save(
                      decks.map((deck) => deck.save),
                      source.kind === "account" || (source.kind === "browser" && source.signedIn),
                    )
                  }
                  className={cn(SEAL_BUTTON, "max-sm:w-full disabled:opacity-50 disabled:shadow-none")}
                >
                  {table.saving ? "Saving…" : `Save ${plural(decks.length, "public deck")} and get the link`}
                </button>
                {table.error && <ErrorText>{table.error}</ErrorText>}
                <BasicsNote decks={decks} />
              </div>
              <SeatDetails seat={shown}>
                <ChangeCommander
                  decks={decks}
                  seat={shown}
                  options={state.options}
                  disabled={busy}
                  onChange={(slug) => {
                    setPicked(slug);
                    void replace(decks, shown.key, slug, bracket);
                  }}
                />
              </SeatDetails>
            </div>
          </Sheet>
          <ExampleDeck
            key={shown.key}
            build={{
              groups: shown.result.groups.map(({ category, cards }) => ({ category, cards: cards.map(({ card }) => card) })),
              basics: shown.result.basics,
            }}
          />
        </>
      )}
    </div>
  );
}

/** Basic lands aren't counted against the collection, so the host hears what to bring. */
function BasicsNote({ decks }: { decks: readonly DealtDeck[] }) {
  const needed = basicsNeeded(decks.map((deck) => deck.result));
  if (needed.length === 0) return null;
  return (
    <p className="text-sm text-muted-foreground sm:text-center">
      Basic lands to bring: {needed.map(({ name, quantity }) => plural(quantity, name.replace(/s$/, ""))).join(", ")}
    </p>
  );
}

function ChangeCommander({
  decks,
  seat,
  options,
  disabled,
  onChange,
}: {
  decks: readonly DealtDeck[];
  seat: DealtDeck;
  options: readonly Candidate[];
  disabled: boolean;
  onChange: (slug: string) => void;
}) {
  // A commander card sits at one seat only, its pairs included.
  const others = new Set(decks.filter((deck) => deck.key !== seat.key).flatMap((deck) => [...deck.candidate.commanders]));
  const open = options.filter((c) => c.slug === seat.key || !c.commanders.some((card) => others.has(card)));
  if (open.length < 2) return null;
  return (
    <Select value={seat.key} disabled={disabled} onValueChange={onChange}>
      <SelectTrigger aria-label="Change commander" className="h-11 max-w-full min-w-56">
        {/* The heading over it already names the commander. */}
        <SelectValue>Change commander</SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {open.map((c) => (
          <SelectItem key={c.slug} value={c.slug}>
            {c.match.commanders.map((card) => card.name.split(" // ")[0]).join(" and ")}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
