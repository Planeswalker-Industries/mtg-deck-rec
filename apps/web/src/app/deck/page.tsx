import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { DeckTool } from "@/components/deck/deck-tool";
import { ToolAbout } from "@/components/deck/tool-about";
import { SHEET_STACK } from "@/components/ui/sheet";
import { BUILD_COMMANDER_PARAM, BUILD_DECK_HREF, DECK_TOOL_BUILD, DECK_TOOL_PARAM, UPGRADE_DECK_HREF } from "@/lib/constants";
import { getBuildPopular, getCommanderPage } from "@/lib/server/recs-cache";
import { logError } from "@/lib/server/error-log";
import { shareMetadata } from "@/lib/share-metadata";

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
    aboutTitle: "How the deck builder works",
    about: (
      <>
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
      </>
    ),
  },
  upgrade: {
    href: UPGRADE_DECK_HREF,
    title: "Commander Deck Upgrade Tool: Add, Cut & Swap",
    description:
      "Paste a Magic: The Gathering Commander decklist for cards to add, cut and swap, ranked by what real EDH decks play. Use cards you own, find lower-cost swaps.",
    aboutTitle: "How the upgrade tool works",
    about: (
      <>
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
      </>
    ),
  },
} satisfies Record<string, { href: string; title: string; description: string; aboutTitle: string; about: ReactNode }>;

/** The start the rewrite named; Upgrade for anything else. */
const toolOf = (query: Query) => (query[DECK_TOOL_PARAM] === DECK_TOOL_BUILD ? TOOLS.build : TOOLS.upgrade);

/**
 * The bare address is indexable; with anything of the visitor's own in the query (a commander to build, a saved deck
 * to open, a step to resume) it is one visitor's start, so it stays out of the index while its links are followed, and
 * the canonical names the bare address. `tool` is the rewrite's, not the visitor's.
 */
export async function generateMetadata({ searchParams }: PageProps<"/deck">): Promise<Metadata> {
  const query = await searchParams;
  const tool = toolOf(query);
  const ownQuery = Object.keys(query).some((key) => key !== DECK_TOOL_PARAM);
  return {
    title: tool.title,
    description: tool.description,
    alternates: { canonical: tool.href },
    ...(ownQuery ? { robots: { index: false, follow: true } } : {}),
    ...shareMetadata({ title: tool.title, description: tool.description }),
  };
}

export default function DeckPage({ searchParams }: PageProps<"/deck">) {
  return (
    <div className={SHEET_STACK}>
      {/* The tool reads ?deck=<code> and ?commander=<slug>, and a search param is request-time data under cacheComponents. */}
      <Suspense
        fallback={
          <p role="status" className="text-sm text-muted-foreground">
            Loading the deck tool…
          </p>
        }
      >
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
  return (
    <ToolAbout id="tool-about" title={tool.aboutTitle}>
      {tool.about}
    </ToolAbout>
  );
}

/**
 * On Build, `?commander=<slug>` (a commander page's "Build this Commander") opens the picker with that commander, or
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
  const [page, popular] = await Promise.all([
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
  ]);
  return <DeckTool prefill={page?.key.commanders ?? null} popular={popular} />;
}
