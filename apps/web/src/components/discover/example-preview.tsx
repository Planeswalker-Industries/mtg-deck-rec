import Link from "next/link";
import { cn } from "cn";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { ColorIdentity } from "@/components/deck/color-identity";
import { Sheet } from "@/components/ui/sheet";
import { commandersIdentity, displayName } from "@/lib/cards";
import { DISCOVER_EXAMPLE_HREF, SEAL_OUTLINE_BUTTON, SECTION_TITLE, TEXT_LINK } from "@/lib/constants";
import { EXAMPLE_SETS } from "@/lib/discover-example";
import { EXAMPLE } from "@/lib/server/discover-example-snapshot";
import { CommanderMatchItem } from "./commander-match";
import { ExampleFact, FilledValue } from "./example-fact";

/**
 * What Discover finds, shown under its first screen to a visitor with no collection: the example page's best fit and the
 * next match, with the way to the whole of it. A server component, so the snapshot stays out of the browser's code.
 */
export function ExamplePreview() {
  const { commanders, build, others, topdeck } = EXAMPLE;
  const nothingToBuy = build.open === 0 && build.filledByValue === 0;
  const next = others[0];
  return (
    <Sheet padding="wide" aria-labelledby="preview-heading" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="preview-heading" className={SECTION_TITLE}>
          An example
        </h2>
        <p className="text-sm">
          From one copy of every card in{" "}
          {EXAMPLE_SETS.map((set, i) => (
            <span key={set.code}>
              {i > 0 && " and "}
              <a href={`https://scryfall.com/sets/${set.code.toLowerCase()}`} className={TEXT_LINK}>
                {set.name}
              </a>
            </span>
          ))}
        </p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2 lg:gap-8">
        <div className="flex flex-col gap-4">
          <CommanderPlate as="div" commanders={commanders} bright>
            <div className="flex min-h-28 flex-col justify-between gap-3 p-4">
              <h3 className={cn(SECTION_TITLE, "max-w-[75%] text-(--wood-ink) shade-on-bright-art")}>
                {commanders.map(displayName).join(" and ")}
              </h3>
              <ColorIdentity identity={commandersIdentity(commanders)} />
            </div>
          </CommanderPlate>
          <dl className="grid grid-cols-3 gap-3">
            <ExampleFact value={<FilledValue filled={build.filled} slots={build.slots} />} label="slots filled" />
            {nothingToBuy && <ExampleFact value="$0" label="to buy" />}
            <ExampleFact value={build.estimatedBracket} label="estimated bracket" />
          </dl>
          {nothingToBuy && <p className="-mt-2 text-xs text-muted-foreground">Basic lands assumed</p>}
        </div>
        {next && (
          <ul>
            <CommanderMatchItem match={next} example brief={{ topdeck }} />
          </ul>
        )}
      </div>
      <div className="flex justify-center border-t border-seam pt-4">
        <Link href={DISCOVER_EXAMPLE_HREF} className={cn(SEAL_OUTLINE_BUTTON, "max-sm:w-full sm:min-w-56")}>
          See the whole example
        </Link>
      </div>
    </Sheet>
  );
}
