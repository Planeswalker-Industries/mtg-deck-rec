import type { Metadata } from "next";
import { Suspense } from "react";
import { CollectionTool } from "@/components/collection/collection-tool";
import { PageLoading } from "@/components/ui/page-loading";
import { buildReturnSlug } from "@/lib/build-return";
import { commanderShortName } from "@/lib/cards";
import { safeNextPath } from "@/lib/safe-path";
import { logError } from "@/lib/server/error-log";
import { getCommanderCards, getCorpusCredits } from "@/lib/server/recs-cache";

export const metadata: Metadata = {
  title: "Import your collection",
  description: "Import your Magic collection so the deck tool can suggest cards you own.",
  // A collection is personal and lives in the visitor's browser or account; nothing here is worth indexing.
  robots: { index: false, follow: true },
};

export default function CollectionImportPage({ searchParams }: PageProps<"/collection/import">) {
  return (
    <Suspense fallback={<PageLoading shape="form" label="Loading collection import" />}>
      <CollectionEntry searchParams={searchParams} />
    </Suspense>
  );
}

/**
 * The way back to the build start, named for what it does ("Build Krenko from my cards"); undefined for any other return
 * address. The commander is read by its slug, never from words in the address; an unknown one goes unnamed.
 */
async function buildBackLabel(next: string | string[] | undefined): Promise<string | undefined> {
  const slug = typeof next === "string" ? buildReturnSlug(safeNextPath(next, "")) : null;
  if (slug === null) return undefined;
  if (!slug) return "Build from my cards";
  const commanders = await getCommanderCards(slug).catch((error: unknown) => {
    logError({ area: "collection.import.commander", error, level: "warning", context: { commander: slug } });
    return null;
  });
  return commanders ? `Build ${commanderShortName(commanders)} from my cards` : "Build from my cards";
}

async function CollectionEntry({ searchParams }: Pick<PageProps<"/collection/import">, "searchParams">) {
  const [{ topdeck }, backLabel] = await Promise.all([
    // A failed read credits TopDeck.gg anyway: a credit too many is harmless, a missing one isn't.
    getCorpusCredits().catch((error: unknown) => {
      logError({ area: "collection.import.credits", error, level: "warning" });
      return { topdeck: true };
    }),
    searchParams.then(({ next }) => buildBackLabel(next)),
  ]);
  return <CollectionTool topdeck={topdeck} backLabel={backLabel} />;
}
