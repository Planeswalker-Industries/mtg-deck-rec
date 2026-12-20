import type { Metadata } from "next";
import { Suspense } from "react";
import { DeckTool } from "@/components/deck/deck-tool";
import { ToolAbout } from "@/components/deck/tool-about";
import { SHEET_STACK } from "@/components/ui/sheet";
import { BUILD_COMMANDER_PARAM, BUILD_DECK_HREF } from "@/lib/constants";
import { getCommanderPage } from "@/lib/server/recs-cache";
import { logError } from "@/lib/server/error-log";
import { shareMetadata } from "@/lib/share-metadata";
import { toolRobots } from "@/lib/tool-metadata";

const TITLE = "Commander (EDH) Deck Builder for Any Commander";
const DESCRIPTION =
  "Build an MTG Commander deck around any commander, at your bracket and budget. Picks follow what real EDH decks play, and can come from cards you own.";

export async function generateMetadata({ searchParams }: PageProps<"/build">): Promise<Metadata> {
  return {
    title: TITLE,
    description: DESCRIPTION,
    alternates: { canonical: BUILD_DECK_HREF },
    ...toolRobots(await searchParams),
    ...shareMetadata({ title: TITLE, description: DESCRIPTION }),
  };
}

export default function BuildPage({ searchParams }: PageProps<"/build">) {
  return (
    <div className={SHEET_STACK}>
      {/* The tool reads ?commander=<slug> to open with a commander picked, and a search param is request-time data under
          cacheComponents. */}
      <Suspense
        fallback={
          <p role="status" className="text-sm text-muted-foreground">
            Loading the deck builder…
          </p>
        }
      >
        <BuildEntry searchParams={searchParams} />
      </Suspense>
      <ToolAbout id="build-about" title="How the deck builder works">
        <p>
          Pick any commander, or a partner pair, and the bracket your table plays at. Set a limit per card and a total to spend, and the
          build keeps to them.
        </p>
        <p>
          You get a full 100-card Commander (EDH) deck, built around what your commander does, with the lands, ramp, card draw and removal
          every deck needs. Cards are ranked by how often real decks with that commander play them.
        </p>
        <p>
          Build from your collection and it picks from the cards you own; you decide whether it may fill the gaps with cards to buy. Then
          tune the deck with adds, cuts and swaps, buy what&apos;s missing, or save it to your account.
        </p>
      </ToolAbout>
    </div>
  );
}

/**
 * `?commander=<slug>` (a commander page's "Build this Commander") opens the build start with that commander, or both
 * partners of a pair, already picked. The slug is resolved here, from the cached commander page, so the picker opens
 * filled rather than filling in after a client request. An unknown slug, or a failed read, leaves the picker empty:
 * the prefill is a convenience, never a reason for the deck tool not to open.
 */
async function BuildEntry({ searchParams }: Pick<PageProps<"/build">, "searchParams">) {
  const commander = (await searchParams)[BUILD_COMMANDER_PARAM];
  const page =
    typeof commander === "string"
      ? await getCommanderPage(commander).catch((error: unknown) => {
          logError({ area: "build.page.prefill", error, level: "warning", context: { commander } });
          return null;
        })
      : null;
  return <DeckTool prefill={page?.key.commanders ?? null} />;
}
