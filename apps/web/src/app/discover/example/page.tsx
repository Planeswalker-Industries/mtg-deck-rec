import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { DeckSources } from "@/components/cards/deck-sources";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { ColorIdentity } from "@/components/deck/color-identity";
import { CommanderMatchItem } from "@/components/discover/commander-match";
import { ExampleDeck } from "@/components/discover/example-deck";
import { ErrorText } from "@/components/ui/error-text";
import { PageLoading } from "@/components/ui/page-loading";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { commandersIdentity, displayName } from "@/lib/cards";
import {
  DISCOVER_EXAMPLE_HREF,
  DISCOVER_IMPORT_HREF,
  PAGE_TITLE,
  SEAL_BUTTON,
  SECTION_TITLE,
  SUBSECTION_TITLE,
  TEXT_LINK,
} from "@/lib/constants";
import { EXAMPLE_SETS, exampleContext } from "@/lib/discover-example";
import { logError } from "@/lib/server/error-log";
import { NotFoundError } from "@/lib/server/recs";
import { getDiscoverExample } from "@/lib/server/recs-cache";
import type { DiscoverExample } from "@/lib/server/discover-example";
import { shareMetadata } from "@/lib/share-metadata";

const TITLE = "Example: Commander decks from one set of cards";
const DESCRIPTION =
  "See an example before importing: the Commander (EDH) commanders one set of Magic: The Gathering cards suits, and a 99-card deck built from them.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: DISCOVER_EXAMPLE_HREF },
  ...shareMetadata({ title: TITLE, description: DESCRIPTION }),
};

const MOCKS = process.env.NEXT_PUBLIC_USE_MOCKS === "1";
const FAILED = "The example can't be shown right now. Try again later, or import your own collection.";

function ImportButton() {
  return (
    <Link href={DISCOVER_IMPORT_HREF} className={`${SEAL_BUTTON} max-sm:self-stretch sm:self-start`}>
      Import your collection
    </Link>
  );
}

/** Which cards the example used, in words: the sets, each with its list on Scryfall. */
function ExampleCards() {
  if (MOCKS) return <p>This is an example, not your collection. It holds a handful of sample cards.</p>;
  return (
    <p>
      This is an example, not your collection. It holds one copy of every card printed in{" "}
      {EXAMPLE_SETS.map((set, i) => (
        <span key={set.code}>
          {i > 0 && " and "}
          <a href={`https://scryfall.com/sets/${set.code.toLowerCase()}`} className={TEXT_LINK}>
            {set.name} ({set.code})
          </a>
        </span>
      ))}
      , and nothing else.
    </p>
  );
}

/** The bracket the built deck lands at, when it is under the one asked for. */
function BracketLine({ build }: { build: DiscoverExample["build"] }) {
  const { bracket } = exampleContext([], []);
  const { shortfall, estimatedBracket } = build;
  if (!shortfall || estimatedBracket >= bracket) return null;
  return (
    <p>
      Below bracket {bracket}: these cards make a bracket {estimatedBracket} deck.
      {shortfall.unrestricted !== null &&
        (shortfall.unrestricted < bracket ? " A build from any card fell short of it too." : " Cards outside the example would be needed.")}
    </p>
  );
}

function BuiltDeck({ build, short }: Pick<DiscoverExample, "build" | "short">) {
  const { commanders } = build.commanderKey;
  const { slots, filled, open } = build.feasibility;
  const names = commanders.map(displayName).join(" and ");
  return (
    <>
      <Sheet padding="wide" aria-labelledby="built-heading" className="flex flex-col gap-3">
        <h2 id="built-heading" className={SECTION_TITLE}>
          A deck built from these cards
        </h2>
        <div className="max-w-xl">
          <CommanderPlate as="div" commanders={commanders}>
            <div className="flex min-h-28 flex-col justify-between gap-3 p-4">
              <h3 className={`${SUBSECTION_TITLE} max-w-[75%] text-(--wood-ink) text-on-art`}>{names}</h3>
              <ColorIdentity identity={commandersIdentity(commanders)} />
            </div>
          </CommanderPlate>
        </div>
        <p>
          <strong className="text-lg">
            {filled} of {slots}
          </strong>{" "}
          cards beside the commander filled from the example, basic lands included.
          {open > 0 ? ` ${open} ${open === 1 ? "slot stays" : "slots stay"} open.` : " Nothing to buy."}
        </p>
        <BracketLine build={build} />
        {short.length > 0 && (
          <div className="flex flex-col gap-1">
            <p>Where it falls short:</p>
            <ul className="flex list-disc flex-col gap-1 pl-6 text-muted-foreground">
              {short.map((line) => (
                <li key={line.label}>
                  {line.label}
                  {line.short !== null && `: ${line.short} short`}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Sheet>
      <ExampleDeck build={build} />
    </>
  );
}

async function Results() {
  // Read on request, never at build: the database may not have the ranking's functions yet (and the build must pass).
  await connection();
  let example: DiscoverExample;
  try {
    example = await getDiscoverExample();
  } catch (error) {
    logError({
      area: "discover.example",
      error,
      code: "UPSTREAM_UNAVAILABLE",
      shown: FAILED,
      // A database without Discover yet is no fault (`getDiscover`).
      ...(error instanceof NotFoundError ? { level: "warning" as const } : {}),
    });
    return (
      <Sheet padding="wide">
        <ErrorText>{FAILED}</ErrorText>
      </Sheet>
    );
  }
  const { cardCount, considered, matches, build, short, topdeck } = example;
  return (
    <>
      <Sheet padding="wide" aria-labelledby="matches-heading" className="flex flex-col gap-3">
        <h2 id="matches-heading" className={SECTION_TITLE}>
          Commanders these cards suit
        </h2>
        <p className="text-sm text-muted-foreground">
          {cardCount.toLocaleString("en-US")} different cards. {considered.toLocaleString("en-US")} commanders among them compared with real
          decks; the closest {matches.length === 1 ? "one is" : `${matches.length} are`} here.
        </p>
        <ul aria-label="Commanders these cards suit" className="grid items-start gap-x-8 gap-y-6 lg:grid-cols-2">
          {matches.map((match) => (
            <CommanderMatchItem key={match.slug} match={match} example />
          ))}
        </ul>
      </Sheet>
      <BuiltDeck build={build} short={short} />
      <Sheet padding="wide" className="flex flex-col gap-3">
        <h2 className={SECTION_TITLE}>Now try it with yours</h2>
        <ImportButton />
      </Sheet>
      {!MOCKS && (
        <Sheet as="footer" padding="note" className="text-xs text-muted-foreground">
          <p>
            <DeckSources topdeck={topdeck} />
          </p>
        </Sheet>
      )}
    </>
  );
}

export default function DiscoverExamplePage() {
  return (
    <div className={SHEET_STACK}>
      <Sheet padding="wide" aria-labelledby="example-heading" className="flex flex-col gap-3">
        <h1 id="example-heading" className={PAGE_TITLE}>
          An example collection
        </h1>
        <ExampleCards />
        <ImportButton />
      </Sheet>
      <Suspense
        fallback={
          <Sheet padding="wide">
            <PageLoading shape="grid" inSheet label="Building the example" />
          </Sheet>
        }
      >
        <Results />
      </Suspense>
    </div>
  );
}
