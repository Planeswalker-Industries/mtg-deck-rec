"use client";

import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ChevronRight } from "lucide-react";
import { cn } from "cn";
import type { CardId } from "@mtg/core/contract";
import { missingFromCoverage, shoppingList } from "@mtg/core/shop";
import { getHomeDecksAction } from "@/app/decks/actions";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { TitledPlate } from "@/components/cards/titled-plate";
import { useCollectionSource } from "@/components/collection/use-collection-source";
import { ColorIdentity } from "@/components/deck/color-identity";
import { buildCart } from "@/components/deck/build/use-deck-build";
import { useDeckCoverage } from "@/components/deck/use-deck-coverage";
import { CARD_BACK_SRC, DeckStack, deckHref, identityOf } from "@/components/decks/deck-tile";
import { DeckState } from "@/components/decks/deck-state";
import { SavedDeckOwnershipProvider, useSavedDeckOwnership } from "@/components/decks/saved-deck-ownership";
import { useShoppingCart } from "@/components/decks/use-shopping-cart";
import { ErrorText } from "@/components/ui/error-text";
import { BookSpread } from "@/components/ui/book-spread";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { DECK_LIST, DECK_ROW, DECK_ROW_STACK, DECK_ROW_WORDS, DeckRowPlaces } from "./returning-skeleton";
import { STORE_NAMES } from "@/lib/affiliate";
import { callAction } from "@/lib/api/call-action";
import { readUnsavedDeck, type ReadyBuild, type UnsavedDeck } from "@/lib/built-deck";
import { commandersIdentity, displayName } from "@/lib/cards";
import { collectionCounts } from "@/lib/deck-collection";
import {
  ACTION_PAIR,
  BUILD_DECK_HREF,
  FOCUS_RING,
  PAGE_TITLE,
  PHONE_HIT_AREA,
  SEAL_BUTTON,
  SEAL_OUTLINE_BUTTON,
  SECTION_TITLE,
  START_PARAM,
  START_SAVE,
  TEXT_LINK,
  UPGRADE_DECK_HREF,
} from "@/lib/constants";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { HOME_GIVE_UP_MS, hasSessionCookie, writeHomeDeckCount } from "@/lib/home-returning";
import { RESUME_BUILD, RESUME_DECK, RESUME_PARAM } from "@/lib/pending-save";
import { readRecentDeckCodes } from "@/lib/recent-decks";
import { useGaveUp } from "@/lib/use-gave-up";
import type { HomeDeck, HomeDecks } from "@/lib/server/saved-decks";

/** A saved deck has no round. */
const NO_ROUND: readonly CardId[] = [];

/** A built deck's cards to buy, counted as the built page counts them. */
function useBuildToBuy(build: ReadyBuild | null): number | null {
  const { source } = useCollectionSource();
  const [copies, setCopies] = useState<ReadonlyMap<CardId, number> | null>(null);
  // Only from a collection that was read: with none (its read failed, say) every card would count as one to buy.
  const wantsCopies = build?.fromCollection === true && (source.kind === "browser" || source.kind === "account");
  useEffect(() => {
    if (!wantsCopies) return;
    let live = true;
    // A failed read leaves the count unsaid, rather than calling every card one to buy.
    void collectionCounts(source)
      .then((read) => live && setCopies(read))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wantsCopies, source]);
  return useMemo(() => {
    if (!build || (build.fromCollection && copies === null)) return null;
    const { entries, missing } = buildCart(build.result, build.fromCollection ? copies : null);
    return missing === undefined ? null : shoppingList({ entries, missing, roundIds: [], scope: "deck" }).count;
  }, [build, copies]);
}

/**
 * The unsaved deck's cards to buy: what the collection doesn't supply. Without a collection a pasted deck counts as the
 * player's own cards, unless it began as a build, which is bought whole.
 */
function useToBuy(unsaved: UnsavedDeck): number | null {
  const { source } = useCollectionSource();
  const pasted = unsaved.kind === "deck" ? (unsaved.deck.deck ?? null) : null;
  const coverage = useDeckCoverage(pasted, source, undefined, true);
  const noCollection = source.kind === "none";
  const fromBuild = useBuildToBuy(unsaved.kind === "build" || noCollection ? unsaved.build : null);
  if (unsaved.kind === "build") return fromBuild;
  if (coverage?.status === "ready") {
    return [...missingFromCoverage(coverage.data.coverage).values()].reduce((sum, quantity) => sum + quantity, 0);
  }
  return noCollection ? fromBuild : null;
}

/** The deck only this browser holds: its commander's art, that it isn't saved, and the two ways on. */
function Unsaved({ unsaved }: { unsaved: UnsavedDeck }) {
  const toBuy = useToBuy(unsaved);
  const name = unsaved.name ?? unsaved.commanders.map(displayName).join(" and ");
  const [page, resume] = unsaved.kind === "build" ? [BUILD_DECK_HREF, RESUME_BUILD] : [UPGRADE_DECK_HREF, RESUME_DECK];
  const href = `${page}?${RESUME_PARAM}=${resume}`;
  return (
    <div className="flex flex-col gap-4">
      <TitledPlate commanders={unsaved.commanders} title={name} heading="h2" priority className="lg:hidden" />
      <div className="flex flex-col gap-2 max-lg:hidden">
        <h2 className={SECTION_TITLE}>{name}</h2>
        <ColorIdentity identity={commandersIdentity(unsaved.commanders)} />
      </div>
      <div className="@container flex flex-col gap-4">
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <DeckState state={{ is: "unsaved" }} lead />
          {toBuy !== null && toBuy > 0 && (
            <span className="text-muted-foreground">
              {toBuy} {toBuy === 1 ? "card" : "cards"} to buy
            </span>
          )}
        </p>
        <div className={cn(ACTION_PAIR, "max-w-md lg:grid-cols-1")}>
          <Link href={href as Route} className={SEAL_BUTTON}>
            Continue
          </Link>
          <Link href={`${href}&${START_PARAM}=${START_SAVE}` as Route} className={SEAL_OUTLINE_BUTTON}>
            Save deck
          </Link>
        </div>
      </div>
    </div>
  );
}

/**
 * What the viewer's collection says of an unbuilt deck, counted and priced as its page's shopping list is: missing
 * cards with their total at the store Buy opens on, or ready to assemble. Without a collection it claims nothing.
 */
function CollectionState({ deckId }: { deckId: string }) {
  const { entries, missing } = useSavedDeckOwnership();
  const cart = useShoppingCart({ entries, missing, roundIds: NO_ROUND, scopeToggle: false, resetKey: deckId });
  const gaveUp = useGaveUp(missing === undefined, HOME_GIVE_UP_MS);
  // A check that never answers leaves the row saying nothing of the collection, not a placeholder for good.
  if (missing === undefined) return gaveUp ? null : <Skeleton className="h-5 w-40" />;
  if (missing === null || !cart.list) return null;
  const { count } = cart.list;
  if (count === 0) return <DeckState state={{ is: "ready" }} />;
  return (
    <>
      <DeckState state={{ is: "missing", count }} />
      {cart.totalUsd !== null && (
        <span className="text-sm">
          <span className="font-mono text-base">{formatUsd(cart.totalUsd)}</span> on {STORE_NAMES[cart.store]}
          {/* On a line of its own everywhere, so a row's height doesn't depend on where the date happens to wrap. */}
          <span className="block text-xs text-muted-foreground">
            {asOfSuffix(cart.asOf).trim()}
            {cart.lacking && ` · ${cart.lacking}`}
          </span>
        </span>
      )}
    </>
  );
}

function HomeDeckRow({ deck, cards }: HomeDeck) {
  const { commanders } = deck.commanderKey;
  return (
    <li className="@container border-t border-seam">
      <Link href={deckHref(deck)} className={cn(FOCUS_RING, DECK_ROW, "group rounded-md")}>
        <DeckStack
          cardSrc={commanders[0]?.images?.front.normal ?? CARD_BACK_SRC}
          companionSrc={deck.companion?.images?.front.normal}
          className={DECK_ROW_STACK}
        />
        {/* One height for every row and its loading place (`DeckRowPlaces`), so nothing moves as states arrive. */}
        <span className={DECK_ROW_WORDS}>
          <span className={cn(SECTION_TITLE, "line-clamp-2 break-words text-primary group-hover:underline")}>{deck.name}</span>
          <ColorIdentity identity={identityOf(deck)} />
          {deck.isBuilt ? (
            <DeckState state={{ is: "built" }} />
          ) : (
            <SavedDeckOwnershipProvider deckId={deck.id} isOwner commanders={commanders} companion={deck.companion ?? null} cards={cards}>
              <CollectionState deckId={deck.id} />
            </SavedDeckOwnershipProvider>
          )}
        </span>
        <ChevronRight aria-hidden className="size-5 shrink-0 text-primary @max-[17rem]:hidden lg:@max-[20rem]:hidden" />
      </Link>
    </li>
  );
}

type Decks = HomeDecks | "loading" | { error: string };
const DECKS_FAILED = "Couldn't load your decks.";

function YourDecks({ decks, rows, id }: { decks: Decks; rows: number; id: string }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h2 id={id} className={SECTION_TITLE}>
          Your decks
        </h2>
        {typeof decks === "object" && "total" in decks && (
          <Link href="/decks" className={cn(TEXT_LINK, PHONE_HIT_AREA, "text-sm font-semibold")}>
            All {decks.total}
          </Link>
        )}
      </div>
      {decks === "loading" ? (
        <DeckRowPlaces rows={rows} />
      ) : "error" in decks ? (
        <div className="flex flex-col items-start gap-1">
          <ErrorText>{decks.error}</ErrorText>
          <Link href="/decks" className={cn(TEXT_LINK, PHONE_HIT_AREA, "text-sm font-semibold")}>
            Open My decks
          </Link>
        </div>
      ) : (
        <ul aria-labelledby={id} className={DECK_LIST}>
          {decks.decks.map((entry) => (
            <HomeDeckRow key={entry.deck.id} {...entry} />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * "Pick up where you left off": the deck only this browser holds, then the account's recent decks with their states,
 * then the ways to start another. `onNothing`: there turns out to be neither.
 */
export default function ReturningView({
  rows,
  startAnother,
  onNothing,
}: {
  /** The places held for saved decks while they load. */
  rows: number;
  startAnother: ReactNode;
  onNothing: () => void;
}) {
  /** Read on every show, not only the first: a deck saved since is no longer unsaved. */
  const [unsaved, setUnsaved] = useState<UnsavedDeck | null | undefined>(undefined);
  const [signedIn, setSignedIn] = useState(false);
  const [decks, setDecks] = useState<Decks>("loading");
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUnsaved(readUnsavedDeck());
    const session = hasSessionCookie();
    setSignedIn(session);
    if (!session) return;
    let live = true;
    // An answer that comes later still replaces this.
    const timer = window.setTimeout(() => setDecks({ error: DECKS_FAILED }), HOME_GIVE_UP_MS);
    void callAction(() => getHomeDecksAction({ codes: readRecentDeckCodes() })).then((r) => {
      window.clearTimeout(timer);
      // A session that has ended reads as signed out.
      if (!live) return;
      if (!r.ok && r.error.code === "UNAUTHENTICATED") {
        setSignedIn(false);
        return;
      }
      if (r.ok) writeHomeDeckCount(r.data.total);
      setDecks(r.ok ? r.data : { error: DECKS_FAILED });
    });
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, []);

  const noDecks = !signedIn || (typeof decks === "object" && "total" in decks && decks.total === 0);
  const nothing = unsaved === null && noDecks;
  useLayoutEffect(() => {
    if (nothing) onNothing();
    // `onNothing` is new every render; `nothing` turns true once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nothing]);
  if (unsaved === undefined || nothing) return null;
  // With no place held (an account last seen without decks) the list appears only once there is one to show.
  const listed = !noDecks && (rows > 0 || decks !== "loading");

  const heading = (
    <h1 id="returning-heading" className={PAGE_TITLE}>
      Pick up where you left off
    </h1>
  );
  if (unsaved && listed) {
    // From `lg` an open book: the deck left open on one page, the player's decks and a new one on the other.
    return (
      <BookSpread
        className="pt-2 md:pt-4 lg:pt-2 lg:[&>:first-child>div]:mt-0 lg:[&>:first-child>div]:min-h-0"
        left={
          <>
            <div className="max-lg:hidden">
              <CommanderPlate as="div" commanders={unsaved.commanders} onPage priority>
                <span />
              </CommanderPlate>
            </div>
            <Sheet padding="wide" aria-labelledby="returning-heading" className="flex flex-col gap-4 lg:-mt-6 lg:px-6 lg:pt-0">
              <h1 id="returning-heading" className={cn(PAGE_TITLE, "lg:text-3xl lg:text-balance")}>
                Pick up where you left off
              </h1>
              <Unsaved unsaved={unsaved} />
            </Sheet>
          </>
        }
        right={
          <>
            <Sheet padding="wide" aria-labelledby="your-decks">
              <YourDecks decks={decks} rows={rows} id="your-decks" />
            </Sheet>
            {startAnother}
          </>
        }
      />
    );
  }
  return (
    <div className={`${SHEET_STACK} pt-2 md:pt-4`}>
      <Sheet padding="wide" aria-labelledby="returning-heading" className="flex flex-col gap-4">
        {heading}
        {unsaved && <Unsaved unsaved={unsaved} />}
        {!unsaved && listed && <YourDecks decks={decks} rows={rows} id="your-decks" />}
      </Sheet>
      {unsaved && listed && (
        <Sheet padding="wide" aria-labelledby="your-decks">
          <YourDecks decks={decks} rows={rows} id="your-decks" />
        </Sheet>
      )}
      {startAnother}
    </div>
  );
}
