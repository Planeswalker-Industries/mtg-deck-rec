import type { Metadata } from "next";
import { Suspense } from "react";
import { BuildFormPage } from "@/components/deck/build/build-form";
import { ToolAbout } from "@/components/deck/tool-about";
import { PageLoading } from "@/components/ui/page-loading";
import { BUILD_COMMANDER_PARAM, BUILD_DECK_HREF } from "@/lib/constants";
import { BUILD_DESCRIPTION, BUILD_TITLE } from "@/lib/seo-text";
import type { BuildPopular } from "@/lib/server/commander-index";
import { logError } from "@/lib/server/error-log";
import { getBuildPopular, getCommanderCards } from "@/lib/server/recs-cache";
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

export default async function BuildPage({ searchParams }: PageProps<"/build">) {
  // Read here, ahead of the address, it is part of the page every server keeps: one read each time the corpus moves, not one
  // for each server and visitor. A failed read is tried again as the form is served.
  const popular = await getBuildPopular().catch(() => null);
  return (
    // ?commander=<slug> is a search param, which is request-time data under cacheComponents.
    <Suspense fallback={<PageLoading shape="form" label="Loading the deck tool" />}>
      <BuildFormEntry searchParams={searchParams} kept={popular} />
    </Suspense>
  );
}

/**
 * `?commander=<slug>` (a commander page's or a card page's build seal) opens the form with that commander, or both
 * partners of a pair, already picked. The slug is resolved here, so the form opens filled rather than filling in after a
 * client request. An unknown slug, or a failed read, leaves the picker empty: the prefill is a convenience, never a reason
 * for the page not to open.
 *
 * The form also offers the most-built commanders as links (`PopularCommanders`), read here so they are in the page's HTML
 * for crawlers. A failed read leaves the section out, for the same reason.
 */
async function BuildFormEntry({ searchParams, kept }: Pick<PageProps<"/build">, "searchParams"> & { kept: BuildPopular | null }) {
  const commander = (await searchParams)[BUILD_COMMANDER_PARAM];
  const slug = typeof commander === "string" ? commander : null;
  const [prefill, popular] = await Promise.all([
    slug === null
      ? null
      : getCommanderCards(slug).catch((error: unknown) => {
          logError({ area: "deck.page.buildPrefill", error, level: "warning", context: { commander: slug } });
          return null;
        }),
    kept ??
      getBuildPopular().catch((error: unknown) => {
        logError({ area: "deck.page.buildPopular", error, level: "warning" });
        return null;
      }),
  ]);
  return (
    <BuildFormPage
      prefill={prefill}
      popular={popular}
      about={<ToolAbout id="build-about" title="How does the Build Tool work?" lines={ABOUT_LINES} />}
    />
  );
}
