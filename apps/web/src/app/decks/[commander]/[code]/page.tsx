import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CircleCheck } from "lucide-react";
import { BuiltCopyToast } from "@/components/decks/built-copy-toast";
import { CopyDeckButton, OwnerEditResume } from "@/components/decks/copy-deck-button";
import { DeckCards } from "@/components/decks/deck-cards";
import { DeckCountStatus } from "@/components/decks/deck-count-status";
import { DeckHeaderActions } from "@/components/decks/deck-header-actions";
import { HEADER_SECONDARY } from "@/components/decks/deck-header-buttons";
import { DeckExport } from "@/components/decks/deck-export";
import { DeckBuilt } from "@/components/decks/deck-built";
import { DeckVisibility } from "@/components/decks/deck-visibility";
import { RememberDeckOpen } from "@/components/decks/remember-deck-open";
import { SavedDeckOwnershipProvider } from "@/components/decks/saved-deck-ownership";
import { SavedDeckCartProvider, SavedDeckShopping, SavedDeckToBuy } from "@/components/decks/saved-deck-shopping";
import { BookSpread } from "@/components/ui/book-spread";
import { ArtBackLink } from "@/components/ui/art-back-link";
import { ArtPortraitHeader } from "@/components/ui/art-portrait-header";
import { CommanderPlate, CompanionName, plateCards } from "@/components/cards/commander-plate";
import { ColorIdentity } from "@/components/deck/color-identity";
import { createAuthClient, getCurrentUser } from "@/lib/server/auth";
import { deckPageExportEntries } from "@/lib/server/deck-export";
import { loadDeckPage } from "@/lib/server/deck-page";
import { createPublicClient } from "@/lib/server/supabase";
import { deckShareText } from "@/lib/deck-share";
import { shareMetadata } from "@/lib/share-metadata";
import { displayName } from "@/lib/cards";
import {
  DECK_BUILT_COPY_PARAM,
  DECK_BUILT_COPY_VALUE,
  DECK_EDIT_PARAM,
  DECK_EDIT_VALUE,
  DECK_SAVED_PARAM,
  DECK_SAVED_VALUE,
  TEXT_LINK,
  PAGE_TITLE,
} from "@/lib/constants";
import { FEEDBACK_LINK_REL, feedbackHref } from "@/lib/feedback";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { PageLoading } from "@/components/ui/page-loading";

const WUBRG = "WUBRG";

/**
 * Never indexed — a deck's page is for sharing a link, not for search results, and the names on it are user-written.
 */
const ROBOTS: Metadata["robots"] = { index: false, follow: false };

/**
 * A saved deck. The same route serves its owner and everyone else: a private deck 404s for a stranger, so its id
 * cannot be probed. The link preview reads the deck as a stranger (no viewer), so a private deck's name never reaches
 * its head, even for its owner.
 */
export async function generateMetadata({ params }: PageProps<"/decks/[commander]/[code]">): Promise<Metadata> {
  const { code } = await params;
  const deck = await loadDeckPage(createPublicClient(), code, null);
  if (!deck) return { robots: ROBOTS };
  const { title, description } = deckShareText(deck);
  return {
    robots: ROBOTS,
    title,
    description,
    // The plate comes from ./opengraph-image.tsx; a deck with no commander has no art and shares the hero.
    ...shareMetadata({ title, description, image: deck.commanders.length > 0 ? "opengraph-image" : undefined }),
  };
}

export default function DeckPage({ params, searchParams }: PageProps<"/decks/[commander]/[code]">) {
  return (
    <Suspense fallback={<PageLoading shape="art" label="Loading deck" view="deck" />}>
      <DeckDetails params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function DeckDetails({ params, searchParams }: PageProps<"/decks/[commander]/[code]">) {
  const [{ code }, query] = await Promise.all([params, searchParams]);
  const user = await getCurrentUser();
  const db = await createAuthClient();
  const deck = await loadDeckPage(db, code, user?.id ?? null);
  if (!deck) notFound();
  // The commander segment is decoration: the code alone resolves the deck, so a stale segment (the deck was
  // renamed to a different commander, or someone hand-edited the URL) still works. Deliberately not redirected to
  // the canonical path — redirect() inside this <Suspense> runs after the shell has streamed, which leaves the
  // visitor on a loading page rather than moving them. The page is noindex, so duplicate paths cost nothing.

  const identity = [...WUBRG].filter((c) => deck.commanders.some((cmd) => cmd.colorIdentity.includes(c))).join("");

  // The commanders and the companion share the plate evenly (T126), each credited.
  const arts = plateCards(deck.commanders, deck.companion).map((card) => {
    const artist = deck.artists[card.id];
    return { art: card.images?.front.artCrop, credit: artist ? { cardName: displayName(card), cardSlug: card.slug, artist } : null };
  });
  const exportEntries = await deckPageExportEntries(db, deck);
  const deckPath = `/decks/${deck.commanderSlug}/${deck.code}`;
  const assembleHref = `${deckPath}/assemble` as Route;
  // A save just landed here: the heading says so, and buying comes next, before the ways to work on the deck.
  const justSaved = deck.isOwner && query[DECK_SAVED_PARAM] === DECK_SAVED_VALUE;

  /* Edit for everyone (anyone else's copies the deck); Upgrade is the owner's. Both quiet: Assemble leads them as the
     seal when the viewer owns every card, otherwise Build/Buy does. */
  const actionsFor = (inBook: boolean) => (
    <DeckHeaderActions assembleHref={assembleHref} inRow={justSaved && !inBook} inBook={inBook}>
      {deck.isOwner ? (
        <>
          <Link href={`${deckPath}/edit` as Route} className={HEADER_SECONDARY}>
            Edit
          </Link>
          <Link href={{ pathname: "/upgrade", query: { deck: deck.code } }} className={HEADER_SECONDARY}>
            Upgrade
          </Link>
          {query[DECK_EDIT_PARAM] === DECK_EDIT_VALUE && <OwnerEditResume deckId={deck.id} deckPath={deckPath} />}
        </>
      ) : (
        <CopyDeckButton
          deckId={deck.id}
          deckPath={deckPath}
          signedIn={user !== null}
          resumeEdit={query[DECK_EDIT_PARAM] === DECK_EDIT_VALUE}
        />
      )}
    </DeckHeaderActions>
  );
  const actions = actionsFor(false);
  const bookActions = actionsFor(true);

  /** Under the art: the deck's name, its colors and its bracket. The commander is named only where the deck isn't called that. */
  const commanderName = deck.commanders.map(displayName).join(" and ");
  const title = (id: string, className: string) => (
    <div>
      <div className="flex items-start gap-3">
        {justSaved && <CircleCheck aria-hidden className="mt-0.5 size-7 shrink-0 text-success" />}
        <h1 id={id} className={`${className} min-w-0 text-balance`}>
          {justSaved ? `Saved ${deck.name}` : deck.name}
        </h1>
      </div>
      <p className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-muted-foreground lining-nums">
        {commanderName !== deck.name && <span>{commanderName || "No commander"}</span>}
        {deck.companion && <CompanionName companion={deck.companion} />}
        <ColorIdentity identity={identity} className="self-center" />
        <DeckCountStatus count={deck.cardCount} />
        {deck.bracket !== null && (
          <span>
            Bracket {deck.bracket}
            {deck.competitive && ", Tournament (cEDH)"}
          </span>
        )}
      </p>
    </div>
  );
  const settings = deck.isOwner ? (
    <>
      <DeckVisibility key="public" deckId={deck.id} isPublic={deck.isPublic} lock={deck.build.publicLocked ? "owner" : undefined} />
      <DeckBuilt key="built" deckId={deck.id} isBuilt={deck.isBuilt} />
    </>
  ) : (
    user !== null && <DeckVisibility key="public" deckId={deck.id} isPublic={deck.isPublic} lock="other" />
  );
  const shopping = <SavedDeckShopping assembleHref={assembleHref} />;
  const cards = (
    <DeckCards
      deckId={deck.id}
      name={deck.name}
      isOwner={deck.isOwner}
      // A stranger sees the comparison only while there is one, or when it names the deck this was copied from (or
      // that it was deleted); the owner also sees that a restored deck matches.
      original={
        deck.original &&
        (deck.isOwner ||
          deck.build.copiedFrom !== null ||
          deck.build.clonedFromDeleted ||
          deck.original.out.length + deck.original.in.length > 0)
          ? deck.original
          : null
      }
      copiedFrom={deck.build.copiedFrom}
      clonedFromDeleted={deck.build.clonedFromDeleted}
      groups={deck.groups}
      lead={justSaved ? actions : undefined}
      exportActions={
        <DeckExport
          key="export"
          entries={exportEntries}
          commanders={deck.commanders.map((c) => c.name)}
          saved={{ commanderSlug: deck.commanderSlug, code: deck.code }}
        />
      }
      settings={settings}
    />
  );

  return (
    <article className={SHEET_STACK}>
      {deck.isOwner && <RememberDeckOpen code={deck.code} />}
      {/* The viewer's collection, read once: the Assemble seal and the shopping list both follow it. */}
      <SavedDeckOwnershipProvider
        deckId={deck.id}
        isOwner={deck.isOwner}
        commanders={deck.commanders}
        companion={deck.companion}
        cards={deck.groups.flatMap((g) => g.cards.map(({ card, quantity }) => ({ card, quantity })))}
      >
        <SavedDeckCartProvider deckId={deck.id}>
          {/* From `lg` an open book, as the built deck is: the commander and what to do on the left, the cards on the right. */}
          <BookSpread
            left={
              <>
                <div className="lg:hidden">
                  <ArtPortraitHeader
                    arts={arts}
                    labelledBy="deck-heading"
                    fitCopy
                    corner={deck.isOwner ? <ArtBackLink href="/decks">Decks</ArtBackLink> : undefined}
                  >
                    <header className="flex min-w-0 flex-col gap-4">
                      {title("deck-heading", PAGE_TITLE)}
                      {!justSaved && actions}
                    </header>
                  </ArtPortraitHeader>
                </div>
                <div className="relative max-lg:hidden">
                  <CommanderPlate commanders={deck.commanders} companion={deck.companion} onPage priority>
                    <div className="-mt-6 px-6 pb-5">{title("deck-heading-book", `${PAGE_TITLE} lg:text-2xl`)}</div>
                  </CommanderPlate>
                  {deck.isOwner && <ArtBackLink href="/decks">Decks</ArtBackLink>}
                </div>
                {shopping}
                <Sheet as="div" className="flex flex-col gap-4 border-t border-seam max-lg:hidden">
                  {bookActions}
                  {settings && <div className="flex flex-wrap items-center gap-x-6">{settings}</div>}
                </Sheet>
              </>
            }
            right={
              <>
                <SavedDeckToBuy />
                {cards}
              </>
            }
          />
        </SavedDeckCartProvider>
      </SavedDeckOwnershipProvider>

      {!deck.isOwner && (
        <Sheet as="p" padding="note" className="text-sm text-muted-foreground">
          This deck was shared by someone using SpellChasm.{" "}
          <Link href={feedbackHref(deckPath)} rel={FEEDBACK_LINK_REL} className={TEXT_LINK}>
            Report it
          </Link>{" "}
          if the name or contents are abusive.
        </Sheet>
      )}

      {/* Assemble's BUILT! opens the new copy with ?built=copy: only its new owner hears about it. */}
      {deck.isOwner && <BuiltCopyToast show={query[DECK_BUILT_COPY_PARAM] === DECK_BUILT_COPY_VALUE} deckPath={deckPath} />}
    </article>
  );
}
