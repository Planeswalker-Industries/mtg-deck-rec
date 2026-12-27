import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { PocketGrid, type PocketItem } from "@/components/cards/pocket-grid";
import { SourceLinks } from "@/components/cards/deck-sources";
import { CommanderSearch } from "@/components/commanders/commander-search";
import { LetterIndex } from "@/components/commanders/letter-index";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { PAGE_TITLE, SECTION_TITLE } from "@/lib/constants";
import { formatDeckCount } from "@/lib/labels";
import { letterCounts } from "@/lib/server/commander-index";
import { getCommanderIndex, getCorpusCredits, getPopularCommanders } from "@/lib/server/recs-cache";
import { shareMetadata } from "@/lib/share-metadata";

const TITLE = "Commander (EDH) decks: every commander";
const DESCRIPTION =
  "Every Magic: The Gathering commander and partner pair with decks behind it: the most built, then A to Z, each with the cards its Commander (EDH) decks run most.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/commanders" },
  ...shareMetadata({ title: TITLE, description: DESCRIPTION }),
};

export default function CommandersPage() {
  return (
    <div className={SHEET_STACK}>
      <Sheet padding="wide" aria-labelledby="commanders-heading" className="flex flex-col gap-2">
        <h1 id="commanders-heading" className={PAGE_TITLE}>
          Commanders
        </h1>
        <p className="max-w-prose text-muted-foreground">What real Commander (EDH) decks run, for every Magic commander.</p>
        {/* Narrower than the sheet on a wide screen: a name and its art need no more. */}
        <div className="mt-2 max-w-md">
          <CommanderSearch />
        </div>
      </Sheet>
      <Suspense
        fallback={
          <Sheet padding="note">
            {/* eslint-disable-next-line no-restricted-syntax -- known: PageLoading belongs here, a change of look not made yet */}
            <p role="status" className="text-sm text-muted-foreground">
              Loading commanders…
            </p>
          </Sheet>
        }
      >
        <CommanderLists />
      </Suspense>
    </div>
  );
}

async function CommanderLists() {
  // Read on request, never at build: the index grows with the corpus, and a slow hosted read must not fail a deploy
  // (the sitemap waits the same way). The reads stay cached for days.
  await connection();
  const [index, popular, credits] = await Promise.all([getCommanderIndex(), getPopularCommanders(), getCorpusCredits()]);
  const items = popular.map((entry): PocketItem => ({
    card: entry.card,
    href: `/commander/${entry.slug}`,
    caption: (
      <span className="flex flex-col items-start gap-0.5">
        {entry.partner && <span>with {entry.partner}</span>}
        <span className="font-mono text-muted-foreground">{formatDeckCount(entry.deckCount)}</span>
      </span>
    ),
  }));

  return (
    <>
      {items.length > 0 && (
        <Sheet padding="wide" aria-labelledby="popular-heading" className="flex flex-col gap-2">
          <h2 id="popular-heading" className={SECTION_TITLE}>
            Popular
          </h2>
          <PocketGrid deferFaces label="Most built commanders" items={items} />
        </Sheet>
      )}
      <Sheet padding="wide" aria-labelledby="a-z-heading" className="flex flex-col gap-3">
        <h2 id="a-z-heading" className={SECTION_TITLE}>
          A to Z
        </h2>
        <LetterIndex counts={letterCounts(index.map((entry) => entry.slug))} />
      </Sheet>
      <Sheet as="footer" padding="note" className="text-xs text-muted-foreground">
        <p>
          Decks: <SourceLinks topdeck={credits.topdeck} />
        </p>
      </Sheet>
    </>
  );
}
