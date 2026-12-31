"use client";

import { lazy, useCallback, useEffect, useRef, useState, useTransition, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import type { Route } from "next";
import { cn } from "cn";
import type { CommanderMatch, DiscoverResult } from "@mtg/core/contract";
import { SourceLinks } from "@/components/cards/deck-sources";
import { useCollectionSource, type CollectionSource } from "@/components/collection/use-collection-source";
import { ShuffleDeck } from "@/components/deck/shuffle-deck";
import { Button, buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { PageHero } from "@/components/ui/page-hero";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tip";
import { BROWSER_COLLECTION_DAYS } from "@/lib/collection-store";
import {
  ACTION_STACK,
  BUILD_DECK_HREF,
  DISCOVER_HREF,
  DISCOVER_IMPORT_HREF,
  PAGE_TITLE,
  SEAL_BUTTON,
  SEAL_OUTLINE_BUTTON,
  PHONE_HIT_AREA,
  SECTION_TITLE,
  TEXT_LINK,
  TIP_TEXT,
} from "@/lib/constants";
import { COLLECTION_VISTA } from "@/lib/landing-art";
import { countStep } from "@/lib/steps";
import { useIsClient } from "@/lib/use-is-client";
import { CommanderMatchItem } from "./commander-match";
import { useDiscover, type DiscoverState } from "./use-discover";

/** Results before "Show more": three rows of two on a desktop, and a phone's first few screens. */
const FIRST_MATCHES = 6;

/**
 * Loaded on the press that opens it: most visits never import. `lazy` in a transition, not `next/dynamic`, which would
 * blank the sheet while it loads; this way the button stays until the panel is there.
 */
const CollectionImport = lazy(() =>
  import("@/components/collection/collection-import").then((module) => ({ default: module.CollectionImport })),
);

const HEADING = "Discover Decks";
/** What the page does, in one line, for a visitor who has nothing on it yet. */
const WHAT_IT_DOES = "See which Commander decks you can build from the cards you own.";
const SIGN_IN_HREF = `/sign-in?next=${encodeURIComponent(DISCOVER_HREF)}` as Route;

/** Why the order isn't the count of cards owned: opened from the heading over the matches. */
const HOW_RANKED = "Commanders ranked by the cards in your collection typically found among their decks.";

/**
 * Discover Decks: the commanders the visitor's collection suits. Until there are results, the page's opening sheet says
 * what it does (in the server's HTML) with the next step under it; with them, a short heading gives way to the list.
 * The import opens in place and stays until the player goes on from it, while the results load behind it.
 * `topdeck`: TopDeck.gg's tournament decks are counted, so it is credited. `example`: what it finds, under the first
 * screen of a visitor with no collection.
 */
export function Discover({ topdeck, example }: { topdeck: boolean; example: ReactNode }) {
  const { source, setSource, refreshing } = useCollectionSource();
  const { state, retry } = useDiscover(source, refreshing);
  const [importing, setImporting] = useState(false);
  // A page left with the import open comes back to what the collection, perhaps imported elsewhere since, suits.
  useEffect(() => () => setImporting(false), []);
  const hasMatches = !importing && state.status === "ready" && (state.result.matches.length > 0 || state.result.built.length > 0);
  useEffect(() => countStep("discover_opened"), []);
  useEffect(() => {
    if (hasMatches) countStep("matches_viewed");
  }, [hasMatches]);

  /** The import's "Discover Decks" was pressed and is gone: the heading takes its focus, once there is an answer under it. */
  const goingOn = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const waiting = state.status === "loading" || state.status === "moving";
  useEffect(() => {
    if (!goingOn.current || importing || waiting) return;
    goingOn.current = false;
    heading.current?.focus({ preventScroll: true });
  }, [importing, waiting]);
  const showBuilds = () => {
    goingOn.current = true;
    setImporting(false);
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  if (importing) {
    return (
      <CollectionImport
        heading={HEADING}
        source={source}
        setSource={setSource}
        signInHref={SIGN_IN_HREF}
        fromDiscovery
        deckHref={null}
        onDiscover={showBuilds}
        topdeck={topdeck}
      />
    );
  }
  if (state.status === "ready" && hasMatches) {
    return <Results key={state.key} heading={heading} result={state.result} source={state.source} topdeck={topdeck} />;
  }
  return <Opening heading={heading} state={state} retry={retry} onImport={() => setImporting(true)} example={example} />;
}

/** The opening sheet, its foot by what stands in the way of results. */
function Opening({
  heading,
  state,
  retry,
  onImport,
  example,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  state: DiscoverState;
  retry: () => void;
  onImport: () => void;
  example: ReactNode;
}) {
  const [, startOpening] = useTransition();
  const client = useIsClient();
  const waiting = state.status === "loading" || state.status === "moving";
  return (
    <div className={SHEET_STACK}>
      <PageHero
        id="discover-heading"
        headingRef={heading}
        heading={HEADING}
        intro={<p className="text-foreground">{WHAT_IT_DOES}</p>}
        vista={COLLECTION_VISTA}
        landscapeArt
        slimArt
      >
        <div className="flex flex-col gap-4">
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
            <>
              <div className={ACTION_STACK}>
                <button type="button" className={SEAL_BUTTON} onClick={() => startOpening(onImport)}>
                  Import your collection
                </button>
                <Link href={BUILD_DECK_HREF} className={SEAL_OUTLINE_BUTTON}>
                  No collection? Choose a commander
                </Link>
              </div>
              {!state.signedIn && (
                <p className="text-sm text-muted-foreground">
                  Saved one to your account?{" "}
                  <Link href={SIGN_IN_HREF} className={TEXT_LINK}>
                    Sign in
                  </Link>
                  .
                </p>
              )}
            </>
          )}
          {state.status === "error" && (
            <div className="flex flex-col items-start gap-3">
              <ErrorText>{state.message}</ErrorText>
              <Button type="button" size="lg" variant="outline" onClick={retry}>
                Try again
              </Button>
            </div>
          )}
          {state.status === "ready" && <NothingToShow />}
        </div>
      </PageHero>
      {state.status === "none" && example}
    </div>
  );
}

/** The player owns no commander with enough decks to compare. They can build all the same. */
function NothingToShow() {
  return (
    <div className="flex flex-col gap-3">
      <h2 className={SECTION_TITLE}>No commanders to compare yet</h2>
      <p className="text-muted-foreground">None of the commanders in your collection has enough decks to compare.</p>
      <div className={ACTION_STACK}>
        <Link href={DISCOVER_IMPORT_HREF} className={SEAL_BUTTON}>
          Import more cards
        </Link>
        <Link href={BUILD_DECK_HREF} className={SEAL_OUTLINE_BUTTON}>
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
    <ul aria-label={label} className="grid items-start gap-x-8 gap-y-3 md:grid-cols-2">
      {matches.map((match) => (
        <CommanderMatchItem key={match.slug} match={match} {...(match.slug === focusAt ? { ref: focusAdded } : {})} />
      ))}
    </ul>
  );
}

/** `ranked`: how the order is made opens from the heading. */
function Group({ heading, ranked = false, children }: { heading: string; ranked?: boolean; children: ReactNode }) {
  return (
    <Sheet padding="wide" className="flex flex-col gap-3">
      <h2 className={SECTION_TITLE}>
        {ranked ? (
          <Tip content={HOW_RANKED} className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm text-left")}>
            {heading}
          </Tip>
        ) : (
          heading
        )}
      </h2>
      {children}
    </Sheet>
  );
}

function Results({
  heading,
  result,
  source,
  topdeck,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  result: DiscoverResult;
  source: CollectionSource;
  topdeck: boolean;
}) {
  const [all, setAll] = useState(false);
  const { matches, built } = result;
  const shown = all ? matches : matches.slice(0, FIRST_MATCHES);
  // The server sends those that stand out first, so splitting keeps its order.
  const focusAt = all ? matches[FIRST_MATCHES]?.slug : undefined;
  const standouts = shown.filter((m) => m.standsOut);
  const closest = shown.filter((m) => !m.standsOut);
  const more = matches.length > shown.length && (
    <button type="button" className={cn(SEAL_OUTLINE_BUTTON, "self-center max-sm:self-stretch sm:min-w-56")} onClick={() => setAll(true)}>
      Show more
    </button>
  );
  return (
    <div className={SHEET_STACK}>
      <Sheet padding="wide" aria-labelledby="discover-heading" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 id="discover-heading" ref={heading} tabIndex={-1} className={cn(PAGE_TITLE, "outline-none")}>
            {HEADING}
          </h1>
          <Link href={DISCOVER_IMPORT_HREF} className={buttonVariants({ size: "lg", variant: "outline" })}>
            Add cards
          </Link>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <CollectionNote source={source} />
          <p className="text-sm text-muted-foreground">
            Decks: <SourceLinks topdeck={topdeck} />
          </p>
        </div>
      </Sheet>
      {standouts.length > 0 && (
        <Group heading="Best matches" ranked>
          <Matches label="Best matches" matches={standouts} focusAt={focusAt} />
          {closest.length === 0 && more}
        </Group>
      )}
      {closest.length > 0 &&
        (standouts.length > 0 ? (
          <Group heading="More commanders to try">
            <Matches label="More commanders to try" matches={closest} focusAt={focusAt} />
            {more}
          </Group>
        ) : (
          <Group heading="Closest matches" ranked>
            <Matches label="Closest matches" matches={closest} focusAt={focusAt} />
            {more}
          </Group>
        ))}
      {built.length > 0 && (
        <Group heading="Commanders you've built">
          <Matches label="Commanders you've built" matches={built} />
        </Group>
      )}
    </div>
  );
}
