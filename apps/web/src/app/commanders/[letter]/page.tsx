import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { cn } from "cn";
import { SourceLinks } from "@/components/cards/deck-sources";
import { commandersLetterHref, indexLetterLabel, LetterIndex } from "@/components/commanders/letter-index";
import { ColorIdentity } from "@/components/deck/color-identity";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { PAGE_TITLE, PHONE_HIT_AREA, SECTION_TITLE, TEXT_LINK } from "@/lib/constants";
import { formatDeckCount } from "@/lib/labels";
import { isIndexLetter, type IndexLetter } from "@/lib/commander-letters";
import { groupByLetter, letterCounts } from "@/lib/server/commander-index";
import { getCommanderIndex, getCorpusCredits } from "@/lib/server/recs-cache";
import { NOT_INDEXED } from "@/lib/server/indexing";
import { fitTitle } from "@/lib/seo-text";
import { shareMetadata } from "@/lib/share-metadata";

/** "starting with A", or for the "#" bucket "starting with a number or symbol". */
const startingWith = (letter: IndexLetter) => (letter === "other" ? "a number or symbol" : letter.toUpperCase());

export async function generateMetadata({ params }: PageProps<"/commanders/[letter]">): Promise<Metadata> {
  const { letter } = await params;
  // proxy.ts answers 404 for any other letter; this only keeps a stray render from inventing a title.
  if (!isIndexLetter(letter)) return { title: "Commanders", robots: NOT_INDEXED };
  const title = `Commanders starting with ${startingWith(letter)}: EDH deck stats`;
  const description = `Every Magic commander starting with ${startingWith(letter)}, with how many Commander (EDH) decks run it and the cards they play most.`;
  // A letter with no commanders yet is an empty list: out of the index (the sitemap leaves it out too).
  const empty = letterCounts((await getCommanderIndex()).map((entry) => entry.slug))[letter] === 0;
  return {
    // The "#" bucket's longer name leaves no room for the brand.
    title: { absolute: fitTitle(`Commanders starting with ${startingWith(letter)}`, [": EDH deck stats"]) },
    description,
    ...(empty && { robots: NOT_INDEXED }),
    alternates: { canonical: commandersLetterHref(letter) },
    ...shareMetadata({ title, description }),
  };
}

export default function CommandersLetterPage({ params }: PageProps<"/commanders/[letter]">) {
  return (
    <Suspense
      fallback={
        // eslint-disable-next-line no-restricted-syntax -- known: PageLoading belongs here, a change of look not made yet
        <p role="status" className="text-sm text-muted-foreground">
          Loading commanders…
        </p>
      }
    >
      <LetterDetails params={params} />
    </Suspense>
  );
}

async function LetterDetails({ params }: Pick<PageProps<"/commanders/[letter]">, "params">) {
  const { letter } = await params;
  if (!isIndexLetter(letter)) notFound();
  const [index, credits] = await Promise.all([getCommanderIndex(), getCorpusCredits()]);
  const entries = groupByLetter(index)[letter];
  const label = indexLetterLabel(letter);

  return (
    <div className={SHEET_STACK}>
      <Sheet padding="wide" aria-labelledby="letter-heading" className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <h1 id="letter-heading" className={PAGE_TITLE}>
            Commanders: {label}
          </h1>
          <p className="text-sm text-muted-foreground">
            <Link href="/commanders" className={TEXT_LINK}>
              All commanders
            </Link>
          </p>
        </div>
        <LetterIndex counts={letterCounts(index.map((entry) => entry.slug))} current={letter} />
      </Sheet>
      <Sheet padding="wide" aria-labelledby="list-heading" className="flex flex-col gap-2">
        <h2 id="list-heading" className={SECTION_TITLE}>
          {entries.length.toLocaleString("en-US")} {entries.length === 1 ? "commander" : "commanders"}
        </h2>
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-seam">
            {entries.map((entry) => (
              <li key={entry.slug} className="flex items-center gap-3 py-2">
                <Link
                  href={`/commander/${entry.slug}` as Route}
                  prefetch={false}
                  className={cn(TEXT_LINK, PHONE_HIT_AREA, "min-w-0 flex-1")}
                >
                  {entry.name}
                </Link>
                <ColorIdentity identity={entry.identity} className="shrink-0" />
                <span className="w-28 shrink-0 text-right font-mono text-sm text-muted-foreground">{formatDeckCount(entry.deckCount)}</span>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
      <Sheet as="footer" padding="note" className="text-xs text-muted-foreground">
        <p>
          Decks: <SourceLinks topdeck={credits.topdeck} />
        </p>
      </Sheet>
    </div>
  );
}
