import type { Metadata } from "next";
import { Suspense } from "react";
import { BuildFormPage } from "@/components/deck/build/build-form";
import { ToolAbout } from "@/components/deck/tool-about";
import { PageLoading } from "@/components/ui/page-loading";
import { BUILD_COMMANDER_PARAM, BUILD_DECK_HREF } from "@/lib/constants";
import { BUILD_DESCRIPTION, BUILD_TITLE } from "@/lib/seo-text";
import { logError } from "@/lib/server/error-log";
import { getBuildPopular, getCommanderCard, getCommanderPage } from "@/lib/server/recs-cache";
import { shareMetadata } from "@/lib/share-metadata";

const ABOUT_LINES = [
  "Pick any commander or partner pair, a bracket and a budget.",
  "Get 100 cards, with lands, ramp, draw and removal, ranked by what real decks with that commander play.",
  "Build from your collection, then tune it with adds, cuts and swaps.",
];

/**
 * The canonical names the bare address. No noindex for a query: `/build?commander=…` (every commander page's build link)
 * and tracking parameters keep just the canonical, since noindex with a canonical to another address sends Google
 * conflicting signals and the links' descriptive words never reach /build.
 */
export const metadata: Metadata = {
  title: BUILD_TITLE,
  description: BUILD_DESCRIPTION,
  alternates: { canonical: BUILD_DECK_HREF },
  ...shareMetadata({ title: BUILD_TITLE, description: BUILD_DESCRIPTION }),
};

export default function BuildPage({ searchParams }: PageProps<"/build">) {
  return (
    // ?commander=<slug> is a search param, which is request-time data under cacheComponents.
    <Suspense fallback={<PageLoading shape="form" label="Loading the deck tool" />}>
      <BuildFormEntry searchParams={searchParams} />
    </Suspense>
  );
}

/**
 * `?commander=<slug>` (a commander page's or a card page's build seal) opens the form with that commander, or both
 * partners of a pair, already picked. The slug is resolved here, from the cached commander page, or from the card itself
 * for a commander with no decks yet, so the form opens filled rather than filling in after a client request. An unknown
 * slug, or a failed read, leaves the picker empty: the prefill is a convenience, never a reason for the page not to open.
 *
 * The form also offers the most-built commanders as links (`PopularCommanders`), read here so they are in the page's HTML
 * for crawlers. A failed read leaves the section out, for the same reason.
 */
async function BuildFormEntry({ searchParams }: Pick<PageProps<"/build">, "searchParams">) {
  const commander = (await searchParams)[BUILD_COMMANDER_PARAM];
  const slug = typeof commander === "string" ? commander : null;
  const [page, popular] = await Promise.all([
    slug === null
      ? null
      : getCommanderPage(slug).catch((error: unknown) => {
          logError({ area: "deck.page.buildPrefill", error, level: "warning", context: { commander: slug } });
          return null;
        }),
    getBuildPopular().catch((error: unknown) => {
      logError({ area: "deck.page.buildPopular", error, level: "warning" });
      return null;
    }),
  ]);
  // No commander page means no decks for these commanders yet: the card alone still fills the picker.
  const lone =
    slug !== null && !page
      ? await getCommanderCard(slug).catch((error: unknown) => {
          logError({ area: "deck.page.buildPrefillCard", error, level: "warning", context: { commander: slug } });
          return null;
        })
      : null;
  return (
    <BuildFormPage
      prefill={page?.key.commanders ?? (lone ? [lone] : null)}
      popular={popular}
      about={<ToolAbout id="build-about" title="How does the Build Tool work?" lines={ABOUT_LINES} />}
    />
  );
}
