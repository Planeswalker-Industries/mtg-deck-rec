import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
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
import { formatDeckCount } from "@/lib/labels";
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

/** What the visitor is looking at, and which cards it used: the sets, each with its list on Scryfall. */
function ExampleCards() {
  return (
    <>
      <p>This is the real tool, run on an example instead of your cards.</p>
      {MOCKS ? (
        <p>The example holds a handful of sample cards.</p>
      ) : (
        <p>
          The example holds one copy of every card printed in{" "}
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
      )}
    </>
  );
}

/** Where the built deck lands against the bracket asked for, when under it: only what the two builds reached. */
function BracketLine({ build }: { build: DiscoverExample["build"] }) {
  const { bracket } = exampleContext([], []);
  const { shortfall, estimatedBracket } = build;
  if (!shortfall || estimatedBracket >= bracket) return null;
  return (
    <p>
      Below bracket {bracket}: this build reached bracket {estimatedBracket}.
      {shortfall.unrestricted !== null && ` A build from any card reached bracket ${shortfall.unrestricted}.`}
    </p>
  );
}

/** One of the lead's facts: the number large, what it counts under it. */
function Fact({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="flex flex-col-reverse justify-end gap-1">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-mono text-xl whitespace-nowrap sm:text-2xl">{value}</dd>
    </div>
  );
}

/** The result first: the best-fit commander, what its build came to, and where it falls short. */
function BestFit({ cardCount, build, short, deckCount }: Pick<DiscoverExample, "cardCount" | "build" | "short"> & { deckCount: number }) {
  const { commanders } = build.commanderKey;
  const { slots, filled, filledByValue, open } = build.feasibility;
  const nothingToBuy = open === 0 && filledByValue === 0;
  return (
    <Sheet padding="wide" aria-labelledby="best-heading" className="flex flex-col gap-4">
      <h2 id="best-heading" className={SECTION_TITLE}>
        The best fit
      </h2>
      <p className="text-sm text-muted-foreground">
        Ranked by how many of the cards its decks favor are in the example, measured against chance. Compared with{" "}
        {formatDeckCount(deckCount)}.
      </p>
      <div className="max-w-xl">
        <CommanderPlate as="div" commanders={commanders}>
          <div className="flex min-h-28 flex-col justify-between gap-3 p-4">
            <h3 className={`${SUBSECTION_TITLE} max-w-[75%] text-(--wood-ink) text-on-art`}>{commanders.map(displayName).join(" and ")}</h3>
            <ColorIdentity identity={commandersIdentity(commanders)} />
          </div>
        </CommanderPlate>
      </div>
      <dl className="grid max-w-xl grid-cols-3 gap-3">
        <Fact value={cardCount.toLocaleString("en-US")} label="different cards in the example" />
        <Fact
          value={
            <>
              {filled}
              {/* The word and its spaces in the body face: mono spaces would crowd the next fact on a phone. */}
              <span className="font-sans text-base"> of </span>
              {slots}
            </>
          }
          label="slots filled beside the commander"
        />
        {nothingToBuy && <Fact value="$0" label="to buy" />}
      </dl>
      {nothingToBuy && (
        <p className="text-sm text-muted-foreground">Basic lands are assumed to be at hand, since Build treats them as free.</p>
      )}
      {open > 0 && (
        <p>
          {open} {open === 1 ? "slot stays" : "slots stay"} open.
        </p>
      )}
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
  // The first match is the one built (`loadDiscoverExample`).
  const others = matches.slice(1);
  return (
    <>
      <BestFit cardCount={cardCount} build={build} short={short} deckCount={matches[0]?.deckCount ?? 0} />
      <ExampleDeck build={build} />
      {others.length > 0 && (
        <Sheet padding="wide" aria-labelledby="others-heading" className="flex flex-col gap-3">
          <h2 id="others-heading" className={SECTION_TITLE}>
            Other commanders these cards suit
          </h2>
          <p className="text-sm text-muted-foreground">
            {considered.toLocaleString("en-US")} commanders among these cards were compared with real decks.
          </p>
          <ul aria-label="Other commanders these cards suit" className="grid items-start gap-x-8 gap-y-6 lg:grid-cols-3">
            {others.map((match) => (
              <CommanderMatchItem key={match.slug} match={match} example />
            ))}
          </ul>
        </Sheet>
      )}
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
