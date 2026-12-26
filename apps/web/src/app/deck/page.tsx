import type { Metadata } from "next";
import { Suspense } from "react";
import { DeckTool } from "@/components/deck/deck-tool";
import { ToolAbout } from "@/components/deck/tool-about";
import { SHEET_STACK } from "@/components/ui/sheet";
import { BUILD_COMMANDER_PARAM, BUILD_DECK_HREF, DECK_TOOL_BUILD, DECK_TOOL_PARAM, UPGRADE_DECK_HREF } from "@/lib/constants";
import { LINK_SITES_TEXT } from "@/lib/import-guides";
import { getBuildPopular, getCommanderPage, getCorpusCredits } from "@/lib/server/recs-cache";
import { logError } from "@/lib/server/error-log";
import { RESUME_PARAM } from "@/lib/pending-save";
import { shareMetadata } from "@/lib/share-metadata";
import { PageLoading } from "@/components/ui/page-loading";

/*
 * The deck tool, one page behind two addresses: /build and /upgrade are rewritten here with `?tool=` (next.config.ts),
 * and /deck itself redirects to them (proxy.ts). One page segment keeps the tool mounted when a build moves the address
 * from /build to /upgrade, and when a server action refreshes the page afterwards.
 */

type Query = Awaited<PageProps<"/deck">["searchParams"]>;

/** What each address is, for search engines and for the sheet under the tool. */
const TOOLS = {
  build: {
    href: BUILD_DECK_HREF,
    title: "Commander (EDH) Deck Builder for Any Commander",
    description:
      "Build an MTG Commander deck around any commander, at your bracket and budget. Picks follow what real EDH decks play, and can come from cards you own.",
    aboutTitle: "How does the Build Tool work?",
    about: [
      "Pick any commander or partner pair, a bracket and a budget.",
      "Get 100 cards, with lands, ramp, draw and removal, ranked by what real decks with that commander play.",
      "Build from your collection, then tune it with adds, cuts and swaps.",
    ],
  },
  upgrade: {
    href: UPGRADE_DECK_HREF,
    title: "Commander Deck Upgrade Tool: Add, Cut & Swap",
    description:
      "Paste a Magic: The Gathering Commander decklist for cards to add, cut and swap, ranked by what real EDH decks play. Use cards you own, find lower-cost swaps.",
    aboutTitle: "How does the Upgrade Tool work?",
    about: [
      `Paste a Commander decklist, or a link from ${LINK_SITES_TEXT}.`,
      "Get cards to add and cut, and swaps that do the same job, ranked by what real decks with your commander play.",
      "Import your collection to use cards you own, and set a budget.",
    ],
  },
} satisfies Record<string, { href: string; title: string; description: string; aboutTitle: string; about: readonly string[] }>;

/** The start the rewrite named; Upgrade for anything else. */
const toolOf = (query: Query) => (query[DECK_TOOL_PARAM] === DECK_TOOL_BUILD ? TOOLS.build : TOOLS.upgrade);

/**
 * A visitor's own state in the query: a saved deck to open (`?deck=`) or a step to resume (`?resume=`). The address is
 * then one visitor's, so it stays out of the index.
 */
const VISITOR_STATE_PARAMS: readonly string[] = ["deck", RESUME_PARAM];

/**
 * The canonical always names the bare address. Only a visitor's own state adds noindex: `/build?commander=…` (every
 * commander page's build link) and tracking parameters keep just the canonical, since noindex with a canonical to
 * another address sends Google conflicting signals and the links' descriptive words never reach /build.
 */
export async function generateMetadata({ searchParams }: PageProps<"/deck">): Promise<Metadata> {
  const query = await searchParams;
  const tool = toolOf(query);
  const visitorState = Object.keys(query).some((key) => VISITOR_STATE_PARAMS.includes(key));
  return {
    title: tool.title,
    description: tool.description,
    alternates: { canonical: tool.href },
    ...(visitorState ? { robots: { index: false, follow: true } } : {}),
    ...shareMetadata({ title: tool.title, description: tool.description }),
  };
}

export default function DeckPage({ searchParams }: PageProps<"/deck">) {
  return (
    <div className={SHEET_STACK}>
      {/* The tool reads ?deck=<code> and ?commander=<slug>, and a search param is request-time data under cacheComponents. */}
      <Suspense fallback={<PageLoading shape="form" label="Loading the deck tool" />}>
        <DeckToolEntry searchParams={searchParams} />
      </Suspense>
      {/* Which sheet depends on the rewrite's query too; it streams with the page's HTML, so crawlers read it. */}
      <Suspense>
        <ToolAboutEntry searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function ToolAboutEntry({ searchParams }: Pick<PageProps<"/deck">, "searchParams">) {
  const tool = toolOf(await searchParams);
  return <ToolAbout id="tool-about" title={tool.aboutTitle} lines={tool.about} />;
}

/**
 * On Build, `?commander=<slug>` (a commander page's build seal) opens the picker with that commander, or
 * both partners of a pair, already picked. The slug is resolved here, from the cached commander page, so the picker
 * opens filled rather than filling in after a client request. An unknown slug, or a failed read, leaves the picker
 * empty: the prefill is a convenience, never a reason for the deck tool not to open.
 *
 * Build's picker also offers the most-built commanders as links (`PopularCommanders`), read here so they are in the
 * page's HTML for crawlers. A failed read leaves the section out, for the same reason.
 */
async function DeckToolEntry({ searchParams }: Pick<PageProps<"/deck">, "searchParams">) {
  const query = await searchParams;
  const commander = query[BUILD_COMMANDER_PARAM];
  const build = toolOf(query) === TOOLS.build;
  const [page, popular, credits] = await Promise.all([
    build && typeof commander === "string"
      ? getCommanderPage(commander).catch((error: unknown) => {
          logError({ area: "deck.page.buildPrefill", error, level: "warning", context: { commander } });
          return null;
        })
      : null,
    build
      ? getBuildPopular().catch((error: unknown) => {
          logError({ area: "deck.page.buildPopular", error, level: "warning" });
          return null;
        })
      : null,
    // A failed read credits TopDeck.gg anyway: a credit too many is harmless, a missing one isn't.
    getCorpusCredits().catch((error: unknown) => {
      logError({ area: "deck.page.credits", error, level: "warning" });
      return { topdeck: true };
    }),
  ]);
  return <DeckTool prefill={page?.key.commanders ?? null} popular={popular} topdeck={credits.topdeck} />;
}
