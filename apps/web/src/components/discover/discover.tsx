"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import type { CommanderMatch, DiscoverResult } from "@mtg/core/contract";
import { DeckSources } from "@/components/cards/deck-sources";
import type { CollectionSource } from "@/components/collection/use-collection-source";
import { ShuffleDeck } from "@/components/deck/shuffle-deck";
import { Button, buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { PageHero } from "@/components/ui/page-hero";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { BROWSER_COLLECTION_DAYS } from "@/lib/collection-store";
import {
  BUILD_DECK_HREF,
  DISCOVER_HREF,
  DISCOVER_IMPORT_HREF,
  PAGE_TITLE,
  SEAL_BUTTON,
  SECTION_TITLE,
  SUBSECTION_TITLE,
  TEXT_LINK,
} from "@/lib/constants";
import { COLLECTION_VISTA } from "@/lib/landing-art";
import { countStep } from "@/lib/steps";
import { useIsClient } from "@/lib/use-is-client";
import { CommanderMatchItem } from "./commander-match";
import { useDiscover, type DiscoverState } from "./use-discover";

/** Results before "Show more": three rows of two on a desktop, and a phone's first few screens. */
const FIRST_MATCHES = 6;

const HEADING = "What can you build?";
const ASIDE = "Let's see what's in the binder.";
const SIGN_IN_HREF = `/sign-in?next=${encodeURIComponent(DISCOVER_HREF)}` as Route;

const LEAD = "See which Commander decks your own cards are closest to, among the commanders you own.";
const ESTIMATES = "These are estimates from deck statistics. Build makes the actual deck.";

/**
 * Discover: the commanders the visitor's collection suits. Until there are results, the page's opening sheet says what
 * it does (it is in the server's HTML) with the next step under it; with them, a short heading gives way to the list.
 * `topdeck`: TopDeck.gg's tournament decks are counted, so it is credited.
 */
export function Discover({ topdeck }: { topdeck: boolean }) {
  const { state, retry } = useDiscover();
  const hasMatches = state.status === "ready" && (state.result.matches.length > 0 || state.result.built.length > 0);
  useEffect(() => countStep("discover_opened"), []);
  useEffect(() => {
    if (hasMatches) countStep("matches_viewed");
  }, [hasMatches]);
  if (state.status === "ready" && hasMatches) {
    return <Results key={state.key} result={state.result} source={state.source} topdeck={topdeck} />;
  }
  return <Opening state={state} retry={retry} />;
}

/** The opening sheet, its foot by what stands in the way of results. */
function Opening({ state, retry }: { state: DiscoverState; retry: () => void }) {
  const client = useIsClient();
  const waiting = state.status === "loading" || state.status === "moving";
  return (
    <PageHero
      id="discover-heading"
      heading={HEADING}
      aside={ASIDE}
      vista={COLLECTION_VISTA}
      slimArt
      intro={
        <>
          <p>{LEAD}</p>
          <p className="text-sm">{ESTIMATES}</p>
        </>
      }
    >
      {waiting && (
        <>
          <Skeleton className="h-11 w-full sm:w-56" />
          {/* Browser only: in the server's HTML it would cover the page's own words for a visitor without script. */}
          {client && (
            <ShuffleDeck
              label={state.status === "moving" ? "Saving your collection to your account" : "Looking through your collection"}
              hold
            />
          )}
        </>
      )}
      {state.status === "none" && (
        <div className="flex flex-col items-start gap-3">
          <Link href={DISCOVER_IMPORT_HREF} className={`${SEAL_BUTTON} max-sm:self-stretch`}>
            Import your collection
          </Link>
          {!state.signedIn && (
            <p className="text-sm text-muted-foreground">
              Saved one to your account?{" "}
              <Link href={SIGN_IN_HREF} className={TEXT_LINK}>
                Sign in
              </Link>
              .
            </p>
          )}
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
      {state.status === "ready" && <NothingToShow considered={state.result.considered} />}
    </PageHero>
  );
}

/**
 * An answer with no commander in it: none owned has enough decks to compare, or the ones compared hold no more of their
 * cards than chance would give. Either way the player can build all the same.
 */
function NothingToShow({ considered }: { considered: number }) {
  return (
    <div className="flex flex-col gap-3">
      <h2 className={SECTION_TITLE}>{considered === 0 ? "No commanders to compare yet" : "No distinctive matches yet"}</h2>
      <p className="text-muted-foreground">
        {considered === 0
          ? "None of the commanders in your collection has enough decks to compare."
          : "Your cards don't point to one of your commanders yet."}{" "}
        Import more of your cards, or build around any commander.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={DISCOVER_IMPORT_HREF} className={`${SEAL_BUTTON} max-sm:w-full`}>
          Import more cards
        </Link>
        <Link href={BUILD_DECK_HREF} className={buttonVariants({ size: "lg", variant: "outline", className: "max-sm:w-full" })}>
          Search commanders
        </Link>
      </div>
    </div>
  );
}

/** A line under the heading about where the collection is, for those it matters to. */
function CollectionNote({ source }: { source: CollectionSource }) {
  if (source.kind === "browser" && !source.signedIn) {
    return (
      <p className="text-sm text-muted-foreground">
        Your collection stays in this browser for {BROWSER_COLLECTION_DAYS} days.{" "}
        <Link href={SIGN_IN_HREF} className={TEXT_LINK}>
          Sign in
        </Link>{" "}
        to keep it.
      </p>
    );
  }
  // Signed in, and the move into the account failed: the next page load tries again.
  if (source.kind === "browser" || (source.kind === "account" && source.pending?.failed)) {
    return (
      <p className="text-sm text-muted-foreground">
        Cards imported in this browser couldn&apos;t move to your account yet. The next visit tries again.
      </p>
    );
  }
  return null;
}

/** A sheet's list of results, two across on a desktop. Each keeps its own height, so opening one moves only itself. */
function Matches({ label, matches, focusAt }: { label: string; matches: readonly CommanderMatch[]; focusAt?: string | undefined }) {
  // "Show more" goes away once pressed: focus moves on to the first result it added.
  const focusAdded = useCallback((item: HTMLLIElement | null) => item?.focus({ preventScroll: true }), []);
  return (
    <ul aria-label={label} className="grid items-start gap-x-8 gap-y-6 lg:grid-cols-2">
      {matches.map((match) => (
        <CommanderMatchItem key={match.slug} match={match} {...(match.slug === focusAt ? { ref: focusAdded } : {})} />
      ))}
    </ul>
  );
}

function Group({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <Sheet padding="wide" className="flex flex-col gap-3">
      <h2 className={SECTION_TITLE}>{heading}</h2>
      {children}
    </Sheet>
  );
}

function Results({ result, source, topdeck }: { result: DiscoverResult; source: CollectionSource; topdeck: boolean }) {
  const [all, setAll] = useState(false);
  const { matches, built, considered } = result;
  const shown = all ? matches : matches.slice(0, FIRST_MATCHES);
  // The server sends those that stand out first, so splitting keeps its order.
  const focusAt = all ? matches[FIRST_MATCHES]?.slug : undefined;
  const standouts = shown.filter((m) => m.standsOut);
  const closest = shown.filter((m) => !m.standsOut);
  const more = matches.length > shown.length && (
    <Button type="button" size="lg" variant="outline" className="self-center max-sm:self-stretch" onClick={() => setAll(true)}>
      Show more
    </Button>
  );
  return (
    <div className={SHEET_STACK}>
      <Sheet padding="wide" aria-labelledby="discover-heading" className="flex flex-col gap-2">
        <h1 id="discover-heading" className={PAGE_TITLE}>
          {HEADING}
        </h1>
        <p className="text-muted-foreground">
          Your closest decks, from the {considered.toLocaleString("en-US")} {considered === 1 ? "commander" : "commanders"} you own with
          enough decks to compare. {ESTIMATES}
        </p>
        <CollectionNote source={source} />
      </Sheet>
      {standouts.length > 0 && (
        <Group heading="Best matches">
          <Matches label="Best matches" matches={standouts} focusAt={focusAt} />
          {closest.length === 0 && more}
        </Group>
      )}
      {closest.length > 0 &&
        (standouts.length > 0 ? (
          <Group heading="Also close">
            <Matches label="Also close" matches={closest} focusAt={focusAt} />
            {more}
          </Group>
        ) : (
          <Group heading="No distinctive matches yet">
            <p className="text-muted-foreground">Your cards don&apos;t point clearly to one commander. You can still build any of them.</p>
            <h3 className={SUBSECTION_TITLE}>Closest matches</h3>
            <Matches label="Closest matches" matches={closest} focusAt={focusAt} />
            {more}
          </Group>
        ))}
      {built.length > 0 && (
        <Group heading="Commanders you've built">
          <Matches label="Commanders you've built" matches={built} />
        </Group>
      )}
      {/* The deck counts are corpus data: its sources are credited wherever it shows. */}
      <Sheet as="footer" padding="note" className="text-xs text-muted-foreground">
        <p>
          <DeckSources topdeck={topdeck} />
        </p>
      </Sheet>
    </div>
  );
}
