"use client";

import { CircleCheck, CircleX, LoaderCircle, TriangleAlert } from "lucide-react";
import type { CardSummary, CommanderRequest, CommanderRequestStatus } from "@mtg/core/contract";
import { DealtCard } from "@/components/cards/dealt-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress-bar";
import { Sheet } from "@/components/ui/sheet";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { displayName } from "@/lib/cards";
import type { CommanderLookup, LookupState } from "./use-commander-lookup";
import type { RefreshStage } from "./use-deck-tool";

/** Progress once a lookup is analyzing its decks, or has ended and waits for its partner's. */
const ANALYZING_PCT = 85;
const STAGE_PCT: Record<RefreshStage, number> = { rating: 90, cuts: 94, adds: 97 };
const ENDED: ReadonlySet<CommanderRequestStatus> = new Set(["done", "not_enough_decks", "failed"]);
const STAGE_TEXT: Record<RefreshStage, string> = { rating: "Rating cards", cuts: "Making cuts", adds: "Making recommendations" };

const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** Archidekt reports 1,000 for any larger count. */
const listedDecks = (n: number) => (n >= 1000 ? "1,000+ decks" : plural(n, "deck"));

/** "Thrasios, Triton Hero and Tymna the Weaver" */
const names = (commanders: readonly CardSummary[]) => commanders.map(displayName).join(" and ");

function minutes(seconds: number): string {
  const n = Math.max(1, Math.round(seconds / 60));
  return plural(n, "minute");
}

function timeLeft(seconds: number | null): string | null {
  if (seconds === null) return null;
  return seconds < 60 ? "Less than a minute left" : `About ${minutes(seconds)} left`;
}

/** One lookup's progress in words. `found` is its first update after the source reported its deck count. */
function requestText(request: CommanderRequest, found: boolean): string {
  switch (request.status) {
    case "queued":
      if (!request.collectorOnline) return "Waiting for the deck collector to start";
      if (request.queuePosition > 0) return `In line behind ${plural(request.queuePosition, "other lookup")}`;
      // First in line: the collector picks it up within seconds.
      return "Scanning for decks with your commander";
    case "checking":
      return "Scanning for decks with your commander";
    case "collecting": {
      const listed = request.decksListed ?? request.decksTarget;
      if (found || request.decksCollected === 0) return `Commander found: ${listedDecks(listed)} on Archidekt`;
      return `Scanning deck ${request.decksCollected.toLocaleString("en-US")} of ${Math.min(request.decksTarget, listed).toLocaleString("en-US")}`;
    }
    case "aggregating":
      return "Analyzing";
    case "done":
      return "Decks are in";
    case "not_enough_decks":
      return `Only ${plural(request.decksListed ?? request.decksCollected, "public deck")} on Archidekt`;
    case "failed":
      return "Couldn't pull decks";
  }
}

/** One lookup's percent done, or null while the size of its job is still unknown. */
function requestProgress(request: CommanderRequest): number | null {
  if (request.status === "aggregating" || ENDED.has(request.status)) return ANALYZING_PCT;
  if (request.status !== "collecting") return null;
  const total = Math.max(1, Math.min(request.decksTarget, request.decksListed ?? request.decksTarget));
  return Math.round(5 + 75 * Math.min(request.decksCollected / total, 1));
}

/** The whole lookup in one line: the reload's step, or the first partner still running. */
function statusText(state: LookupState): string {
  if (state.phase === "complete") return "Complete!";
  if (state.phase !== "running") return "";
  const { requests, stage, found } = state;
  if (stage) return STAGE_TEXT[stage];
  const i = Math.max(
    0,
    requests.findIndex((r) => !ENDED.has(r.status)),
  );
  const request = requests[i];
  if (!request) return "";
  const text = requestText(request, found[i] ?? false);
  return requests.length > 1 ? `${displayName(request.commander)}: ${text}` : text;
}

/** Percent done over every partner's lookup, or null while none knows the size of its job. */
function progressValue(state: LookupState): number | null {
  if (state.phase === "complete") return 100;
  if (state.phase !== "running") return null;
  if (state.stage) return STAGE_PCT[state.stage];
  const values = state.requests.map(requestProgress);
  if (values.every((v) => v === null)) return null;
  return Math.round(values.reduce<number>((sum, v) => sum + (v ?? 0), 0) / values.length);
}

/** The longest wait of the lookups still running. */
function longestEta(requests: readonly CommanderRequest[]): number | null {
  const etas = requests.flatMap((r) => (r.etaSeconds === null ? [] : [r.etaSeconds]));
  return etas.length === 0 ? null : Math.max(...etas);
}

function notEnoughMessage(request: CommanderRequest): string {
  const name = displayName(request.commander);
  if (request.status === "done") {
    return `We pulled ${plural(request.decksCollected, "deck")} for ${name}, but too few of them could be used for play rates. Recommendations are based on what cards do.`;
  }
  return `Archidekt only has ${plural(request.decksListed ?? request.decksCollected, "public deck")} for ${name} so far, not enough for play rates. Recommendations are based on what cards do.`;
}

/** What a partner's own lookup came up short with, or null when it brought its decks in. */
function partnerShortfall(request: CommanderRequest): string | null {
  const name = displayName(request.commander);
  if (request.status === "not_enough_decks") {
    return `Archidekt only has ${plural(request.decksListed ?? request.decksCollected, "public deck")} for ${name} so far.`;
  }
  if (request.status === "failed") return `Couldn't pull decks for ${name}.`;
  return null;
}

function shortfalls(requests: readonly CommanderRequest[]): string {
  return requests.flatMap((r) => partnerShortfall(r) ?? []).join(" ");
}

function notEnoughText(requests: readonly CommanderRequest[]): string {
  const [only] = requests;
  if (only && requests.length === 1) return notEnoughMessage(only);
  const short = shortfalls(requests);
  const lead = short || `We pulled decks for ${names(requests.map((r) => r.commander))}, but too few could be used for play rates.`;
  return `${lead} Recommendations are based on what cards do.`;
}

function RequestIcon({ request, className }: { request: CommanderRequest; className: string }) {
  if (request.status === "done") return <CircleCheck aria-hidden className={`${className} text-success`} />;
  if (request.status === "not_enough_decks") return <TriangleAlert aria-hidden className={`${className} text-warning`} />;
  if (request.status === "failed") return <CircleX aria-hidden className={`${className} text-destructive`} />;
  return <LoaderCircle aria-hidden className={`${className} text-muted-foreground motion-safe:animate-spin`} />;
}

function sheetCommanders(state: LookupState): CardSummary[] {
  return state.phase === "idle" ? [] : state.commanders;
}

/** The commander's card, or a pair's two fanned: the second lower and behind, so both cards' bottom lines show. */
function SheetCards({ commanders }: { commanders: CardSummary[] }) {
  const sizes = "(min-width: 640px) 128px, 104px";
  const [first, second] = commanders;
  if (!first) return null;
  if (!second) return <DealtCard card={first} sizes={sizes} eager frameClassName="row-span-2" />;
  return (
    <div className="row-span-2 grid content-start">
      <DealtCard card={first} sizes={sizes} eager frameClassName="z-10 w-5/6 [grid-area:1/1]" />
      <DealtCard card={second} sizes={sizes} eager frameClassName="mt-12 w-5/6 justify-self-end [grid-area:1/1]" />
    </div>
  );
}

export function CommanderLookupSheet({ lookup }: { lookup: CommanderLookup }) {
  const { state } = lookup;
  const commanders = sheetCommanders(state);
  return (
    <Drawer closeOnBack open={lookup.open && commanders.length > 0} onOpenChange={(open) => !open && lookup.close()}>
      <DrawerContent side="bottom" paper className="p-0">
        {commanders.length > 0 && (
          <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 px-4 py-6 sm:grid-cols-[8rem_minmax(0,1fr)]">
            <SheetCards commanders={commanders} />
            <SheetBody lookup={lookup} commanders={commanders} />
          </div>
        )}
      </DrawerContent>
    </Drawer>
  );
}

function SheetBody({ lookup, commanders }: { lookup: CommanderLookup; commanders: CardSummary[] }) {
  const { state } = lookup;
  const name = names(commanders);
  const pair = commanders.length > 1;

  if (state.phase === "prompt" || state.phase === "declined") {
    const starting = state.phase === "prompt" && state.starting;
    return (
      <>
        <DrawerHeader className="p-0 pr-8">
          <DrawerTitle>
            {state.deckCount === 0 ? `No decks for ${name} yet` : `Only ${plural(state.deckCount, "deck")} for ${name} so far`}
          </DrawerTitle>
          <DrawerDescription className="text-base text-foreground">
            Mind waiting about {minutes(state.estimatedSeconds)} while we pull{" "}
            {state.deckCount === 0 ? "public decks" : "more public decks"} for {pair ? "both" : "it"} from Archidekt? You can keep using the
            deck tool meanwhile.
          </DrawerDescription>
        </DrawerHeader>
        <div className="col-span-2 mt-4 flex flex-col gap-3 sm:col-span-1">
          {state.phase === "prompt" && state.error && (
            <Alert variant="destructive">
              <AlertDescription>{state.error}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="lg" onClick={() => void lookup.approve()} disabled={starting}>
              {starting ? "Starting…" : "Pull decks"}
            </Button>
            <Button size="lg" variant="ghost" onClick={lookup.close} disabled={starting}>
              Not now
            </Button>
          </div>
        </div>
      </>
    );
  }

  if (state.phase === "running" || state.phase === "complete") {
    const { requests } = state;
    const stage = state.phase === "running" ? state.stage : null;
    const following = state.phase === "running" && stage === null;
    const joined = following && requests.every((r) => r.joined);
    const eta = following ? timeLeft(longestEta(requests)) : null;
    const short = state.phase === "complete" && pair ? shortfalls(requests) : "";
    return (
      <>
        <DrawerHeader className="p-0 pr-8">
          <DrawerTitle>
            {state.phase === "complete"
              ? `${name} ${pair ? "are" : "is"} in`
              : joined
                ? `Good news, looks like someone else is also looking for ${name}`
                : `Pulling decks for ${name}`}
          </DrawerTitle>
          <DrawerDescription className="text-base text-foreground">
            {state.phase === "complete"
              ? `Cuts and adds now use play rates from ${pair ? "their" : "its"} decks.${short && ` ${short}`}`
              : joined
                ? "We're already working on it!"
                : "Your recommendations update when it's done."}
          </DrawerDescription>
        </DrawerHeader>
        <div className="col-span-2 mt-6 flex flex-col gap-2 sm:col-span-1">
          {following && pair ? (
            requests.map((request, i) => (
              <div key={request.id} className="flex flex-col gap-1.5">
                <p className="text-sm font-semibold">{displayName(request.commander)}</p>
                <p aria-live="polite" className="flex items-center gap-2">
                  <RequestIcon request={request} className="size-5 shrink-0" />
                  {requestText(request, state.found[i] ?? false)}
                </p>
                <ProgressBar value={requestProgress(request)} label={`Deck lookup for ${displayName(request.commander)}`} />
              </div>
            ))
          ) : (
            <>
              <p aria-live="polite" className="flex items-center gap-2 font-semibold">
                {state.phase === "complete" ? (
                  <CircleCheck aria-hidden className="size-5 text-success" />
                ) : (
                  <LoaderCircle aria-hidden className="size-5 text-muted-foreground motion-safe:animate-spin" />
                )}
                {statusText(state)}
              </p>
              <ProgressBar value={progressValue(state)} label={`Deck lookup for ${name}`} />
            </>
          )}
          {eta && <p className="text-sm text-muted-foreground tabular-nums">{eta}</p>}
          <div className="mt-2">
            {state.phase === "complete" ? (
              <Button size="lg" onClick={lookup.close}>
                See recommendations
              </Button>
            ) : (
              <Button size="lg" variant="outline" onClick={lookup.close}>
                Hide
              </Button>
            )}
          </div>
        </div>
      </>
    );
  }

  if (state.phase === "not_enough" || state.phase === "failed") {
    return (
      <>
        <DrawerHeader className="p-0 pr-8">
          <DrawerTitle>{state.phase === "not_enough" ? `Not enough decks for ${name} yet` : `Couldn't pull decks for ${name}`}</DrawerTitle>
          <DrawerDescription className="text-base text-foreground">
            {state.phase === "not_enough" ? notEnoughText(state.requests) : `${state.message} Try again in a few minutes.`}
          </DrawerDescription>
        </DrawerHeader>
        <div className="col-span-2 mt-4 sm:col-span-1">
          <Button size="lg" variant="outline" onClick={lookup.close}>
            OK
          </Button>
        </div>
      </>
    );
  }

  return null;
}

/**
 * The lookup in the deck tool while its drawer is closed, as its own sheet in the page's stack: progress, a way back to
 * the prompt, or why there's no data. One row on every width, its button on the right.
 */
export function CommanderLookupBar({ lookup }: { lookup: CommanderLookup }) {
  const { state } = lookup;
  if (lookup.open) return null;

  if (state.phase === "running") {
    return (
      <Sheet padding="bar" className="flex items-center gap-3">
        <LoaderCircle aria-hidden className="size-4 shrink-0 text-muted-foreground motion-safe:animate-spin" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <p aria-live="polite" className="truncate text-sm font-semibold">
            {statusText(state)}
          </p>
          <ProgressBar value={progressValue(state)} label={`Deck lookup for ${names(state.commanders)}`} className="h-1.5" />
        </div>
        <Button size="sm" variant="ghost" onClick={lookup.show}>
          Show
        </Button>
      </Sheet>
    );
  }

  if (state.phase === "declined") {
    return (
      <Sheet padding="bar" className="flex items-center gap-3">
        {/* The commander's name is in the deck bar just above; short enough to stay one line on a phone. */}
        <p className="min-w-0 flex-1 text-sm">
          No play data yet<span className="sr-only"> for {names(state.commanders)}</span>.
        </p>
        <Button size="sm" variant="outline" className="shrink-0" onClick={lookup.reconsider}>
          Pull decks
        </Button>
      </Sheet>
    );
  }

  if (state.phase === "not_enough") {
    return (
      <Sheet padding="note">
        <p className="text-sm text-muted-foreground">{notEnoughText(state.requests)}</p>
      </Sheet>
    );
  }

  if (state.phase === "failed") {
    return (
      <Sheet padding="note">
        <p className="text-sm text-muted-foreground">
          Couldn&apos;t pull decks for {names(state.commanders)}: {state.message}
        </p>
      </Sheet>
    );
  }

  return null;
}
