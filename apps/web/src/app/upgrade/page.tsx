import type { Metadata } from "next";
import { Suspense } from "react";
import { DeckTool } from "@/components/deck/deck-tool";
import { ToolAbout } from "@/components/deck/tool-about";
import { SHEET_STACK } from "@/components/ui/sheet";
import { UPGRADE_DECK_HREF } from "@/lib/constants";
import { shareMetadata } from "@/lib/share-metadata";
import { toolRobots } from "@/lib/tool-metadata";

const TITLE = "Commander Deck Upgrade Tool: Add, Cut & Swap";
const DESCRIPTION =
  "Paste a Magic: The Gathering Commander decklist for cards to add, cut and swap, ranked by what real EDH decks play. Use cards you own, find lower-cost swaps.";

export async function generateMetadata({ searchParams }: PageProps<"/upgrade">): Promise<Metadata> {
  return {
    title: TITLE,
    description: DESCRIPTION,
    alternates: { canonical: UPGRADE_DECK_HREF },
    ...toolRobots(await searchParams),
    ...shareMetadata({ title: TITLE, description: DESCRIPTION }),
  };
}

export default function UpgradePage({ searchParams }: PageProps<"/upgrade">) {
  return (
    <div className={SHEET_STACK}>
      {/* The tool reads ?deck=<code> to open a saved deck, and a search param is request-time data under cacheComponents. */}
      <Suspense
        fallback={
          <p role="status" className="text-sm text-muted-foreground">
            Loading the deck tool…
          </p>
        }
      >
        <UpgradeEntry searchParams={searchParams} />
      </Suspense>
      <ToolAbout id="upgrade-about" title="How the upgrade tool works">
        <p>
          Paste a Commander (EDH) decklist, or a link to a public Archidekt deck. Spell Chasm reads the commander and every card, then takes
          you through the deck a step at a time.
        </p>
        <p>
          Add suggests the cards your deck is missing, Cut points to the ones rarely played with your commander, and Swap offers
          replacements that do the same job. Every suggestion is ranked by how often real decks with your commander play it and by what the
          card does, and shows its price.
        </p>
        <p>
          Import your collection and the suggestions lean on the cards you already own. Set a limit per card or for the whole deck to keep
          every upgrade at a price that suits you.
        </p>
      </ToolAbout>
    </div>
  );
}

/**
 * Waits for the request, as the metadata does (it reads the query), so the page is request-time on purpose and the
 * tool's own `useSearchParams` reads sit under this boundary. The tool takes everything else from the address itself.
 */
async function UpgradeEntry({ searchParams }: Pick<PageProps<"/upgrade">, "searchParams">) {
  await searchParams;
  return <DeckTool prefill={null} />;
}
