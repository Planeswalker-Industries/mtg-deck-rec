import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { DeckTool } from "@/components/deck/deck-tool";
import { ToolAbout } from "@/components/deck/tool-about";
import { PageLoading } from "@/components/ui/page-loading";
import { UPGRADE_DECK_HREF } from "@/lib/constants";
import { LINK_SITES_TEXT } from "@/lib/import-guides";
import { RESUME_PARAM } from "@/lib/pending-save";
import { creditsTopdeck } from "@/lib/server/topdeck-credit";
import { shareMetadata } from "@/lib/share-metadata";

/* The page at /upgrade, which is rewritten here (next.config.ts); a visitor's own /deck redirects there (proxy.ts). */

const TITLE = "Commander Deck Upgrade Tool: Add, Cut & Swap";
const DESCRIPTION =
  "Paste a Magic: The Gathering Commander decklist for cards to add, cut and swap, ranked by what real EDH decks play. Use cards you own, find lower-cost swaps.";
const ABOUT_LINES = [
  `Paste a Commander decklist, or a link from ${LINK_SITES_TEXT}.`,
  "Get cards to add and cut, and swaps that do the same job, ranked by what real decks with your commander play.",
  "Import your collection to use cards you own, and set a budget.",
];

/**
 * A visitor's own state in the query: a saved deck to open (`?deck=`) or a step to resume (`?resume=`). The address is
 * then one visitor's, so it stays out of the index.
 */
const VISITOR_STATE_PARAMS: readonly string[] = ["deck", RESUME_PARAM];

/** The canonical always names the bare address. Tracking parameters keep just that; only a visitor's own state adds noindex. */
export async function generateMetadata({ searchParams }: PageProps<"/deck">): Promise<Metadata> {
  const visitorState = Object.keys(await searchParams).some((key) => VISITOR_STATE_PARAMS.includes(key));
  return {
    title: TITLE,
    description: DESCRIPTION,
    alternates: { canonical: UPGRADE_DECK_HREF },
    ...(visitorState ? { robots: { index: false, follow: true } } : {}),
    ...shareMetadata({ title: TITLE, description: DESCRIPTION }),
  };
}

export default function DeckPage() {
  return (
    // The tool reads ?deck=<code> and the rest of its query in the browser.
    <Suspense fallback={<PageLoading shape="form" label="Loading the deck tool" />}>
      <DeckToolEntry />
    </Suspense>
  );
}

/** Rendered at request time, as the page's metadata is: it reads the query (`generateMetadata`). */
async function DeckToolEntry() {
  await connection();
  return (
    <DeckTool
      topdeck={await creditsTopdeck()}
      about={<ToolAbout id="tool-about" title="How does the Upgrade Tool work?" lines={ABOUT_LINES} />}
    />
  );
}
