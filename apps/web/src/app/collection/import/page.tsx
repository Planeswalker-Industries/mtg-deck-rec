import type { Metadata } from "next";
import { Suspense } from "react";
import { CollectionTool } from "@/components/collection/collection-tool";
import { PageLoading } from "@/components/ui/page-loading";
import { logError } from "@/lib/server/error-log";
import { getCorpusCredits } from "@/lib/server/recs-cache";

export const metadata: Metadata = {
  title: "Import your collection",
  description: "Import your Magic collection so the deck tool can suggest cards you own.",
  // A collection is personal and lives in the visitor's browser or account; nothing here is worth indexing.
  robots: { index: false, follow: true },
};

export default function CollectionImportPage() {
  return (
    <Suspense fallback={<PageLoading shape="form" label="Loading collection import" />}>
      <CollectionEntry />
    </Suspense>
  );
}

async function CollectionEntry() {
  // A failed read credits TopDeck.gg anyway: a credit too many is harmless, a missing one isn't.
  const { topdeck } = await getCorpusCredits().catch((error: unknown) => {
    logError({ area: "collection.import.credits", error, level: "warning" });
    return { topdeck: true };
  });
  return <CollectionTool topdeck={topdeck} />;
}
