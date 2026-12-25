import type { Metadata } from "next";
import Link from "next/link";
import { cn } from "cn";
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { SourceLinks } from "@/components/cards/deck-sources";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { ColorIdentity } from "@/components/deck/color-identity";
import { CommanderMatchItem } from "@/components/discover/commander-match";
import { ExampleDeck } from "@/components/discover/example-deck";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Tip } from "@/components/ui/tip";
import { commandersIdentity, displayName } from "@/lib/cards";
import {
  DISCOVER_EXAMPLE_HREF,
  DISCOVER_IMPORT_HREF,
  PAGE_TITLE,
  PHONE_HIT_AREA,
  SEAL_BUTTON,
  SEAL_OUTLINE_BUTTON,
  SECTION_TITLE,
  TEXT_LINK,
  TIP_TEXT,
} from "@/lib/constants";
import { EXAMPLE_SETS, exampleContext } from "@/lib/discover-example";
import { formatDeckCount } from "@/lib/labels";
import type { DiscoverExample } from "@/lib/server/discover-example";
import snapshot from "@/lib/server/discover-example.json";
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

/**
 * A fixed example: the site's own ranking and build, written to the repo by `scripts/build-discover-example.ts`, so the
 * page reads nothing and can't fail or be slow. Typed here because a JSON import's strings aren't literals.
 */
const EXAMPLE = snapshot as unknown as DiscoverExample;
/** Why the order isn't the count of cards in the example: opened from the heading over the other matches. */
const HOW_RANKED = "Commanders ranked by the cards in this collection typically found among their decks.";

/** The seal once the example has been seen, at its foot; its quiet partner over it (`quiet`). */
function ImportButton({ quiet = false }: { quiet?: boolean }) {
  return (
    <Link href={DISCOVER_IMPORT_HREF} className={cn(quiet ? SEAL_OUTLINE_BUTTON : SEAL_BUTTON, "max-sm:w-full sm:min-w-56")}>
      Import your collection
    </Link>
  );
}

/** What the visitor is looking at, and which cards it used: the sets, each with its list on Scryfall. */
function ExampleCards() {
  return (
    <p>
      One copy of every card in{" "}
      {EXAMPLE_SETS.map((set, i) => (
        <span key={set.code}>
          {i > 0 && " and "}
          <a href={`https://scryfall.com/sets/${set.code.toLowerCase()}`} className={TEXT_LINK}>
            {set.name} ({set.code})
          </a>
        </span>
      ))}
      .
    </p>
  );
}

/** Where the built deck lands against the bracket asked for, when under it: each reading apart, so none is taken for another. */
function Brackets({ build }: { build: DiscoverExample["build"] }) {
  const { bracket } = exampleContext([], []);
  const { estimatedBracket, unrestrictedBracket: unrestricted } = build;
  if (estimatedBracket >= bracket) return null;
  const readings = [
    { label: "Target", value: bracket, below: false },
    { label: "Estimated result", value: estimatedBracket, below: true },
    ...(unrestricted === null ? [] : [{ label: "Built from any card", value: unrestricted, below: false }]),
  ];
  return (
    <dl className="grid grid-cols-3 gap-3 border-t border-seam pt-4">
      {readings.map(({ label, value, below }) => (
        <div key={label} className="flex flex-col gap-0.5">
          <dt className="text-sm leading-tight text-muted-foreground">{label}</dt>
          <dd className="font-semibold">
            Bracket {value}
            {below && (
              <span className="flex items-center gap-1 text-xs font-normal text-warning">
                <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
                Below target
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** One of the lead's two facts, what a collection got for nothing: the number at the page's largest, what it counts under it. */
function Fact({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="flex flex-col-reverse justify-end gap-1">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-mono text-2xl leading-tight whitespace-nowrap sm:text-3xl">{value}</dd>
    </div>
  );
}

/** The result first: the best-fit commander, what its build came to, and where it falls short. */
function BestFit({ commanders, build, short, topdeck, deckCount }: Omit<DiscoverExample, "others">) {
  const { slots, filled, filledByValue, open } = build;
  const nothingToBuy = open === 0 && filledByValue === 0;
  return (
    <Sheet padding="wide" aria-labelledby="best-heading" className="flex flex-col gap-4">
      <h2 id="best-heading" className={SECTION_TITLE}>
        The best fit
      </h2>
      {/* The facts beside the plate from `lg`, where the sheet has the width; under it before. */}
      <div className="grid gap-4 lg:grid-cols-2 lg:gap-8">
        <div className="flex flex-col gap-2">
          <CommanderPlate as="div" commanders={commanders} bright>
            <div className="flex min-h-28 flex-col justify-between gap-3 p-4 lg:min-h-36">
              <h3 className={`${SECTION_TITLE} max-w-[75%] text-(--wood-ink) shade-on-bright-art`}>{commanders.map(displayName).join(" and ")}</h3>
              <ColorIdentity identity={commandersIdentity(commanders)} />
            </div>
          </CommanderPlate>
          <p className="text-sm text-muted-foreground">
            From {formatDeckCount(deckCount)}
            {" · "}
            <SourceLinks topdeck={topdeck} />
          </p>
        </div>
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-2 gap-3">
            <Fact
              value={
                <>
                  {filled}
                  {/* The word and its spaces in the body face: mono spaces would crowd the next fact on a phone. */}
                  <span className="mx-1 font-sans text-base"> of </span>
                  {slots}
                </>
              }
              label="slots filled"
            />
            {nothingToBuy && <Fact value="$0" label="to buy, basic lands assumed" />}
          </dl>
          <Brackets build={build} />
        </div>
      </div>
      {open > 0 && (
        <p>
          {open} {open === 1 ? "slot stays" : "slots stay"} open.
        </p>
      )}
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

function Results() {
  const { others, ...best } = EXAMPLE;
  return (
    <>
      <BestFit {...best} />
      <ExampleDeck build={best.build} />
      {others.length > 0 && (
        <Sheet padding="wide" aria-labelledby="others-heading" className="flex flex-col gap-3">
          <h2 id="others-heading" className={SECTION_TITLE}>
            <Tip content={HOW_RANKED} className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm text-left")}>
              Other matches
            </Tip>
          </h2>
          <ul aria-label="Other matches" className="grid items-start gap-x-8 gap-y-3 md:grid-cols-2 lg:grid-cols-3">
            {others.map((match) => (
              <CommanderMatchItem key={match.slug} match={match} example />
            ))}
          </ul>
          <div className="flex justify-center border-t border-seam pt-6">
            <ImportButton />
          </div>
        </Sheet>
      )}
    </>
  );
}

export default function DiscoverExamplePage() {
  return (
    <div className={SHEET_STACK}>
      <Sheet padding="wide" aria-labelledby="example-heading" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex flex-col gap-2">
          <h1 id="example-heading" className={PAGE_TITLE}>
            An example collection
          </h1>
          <ExampleCards />
        </div>
        <ImportButton quiet />
      </Sheet>
      <Results />
    </div>
  );
}
