import type { Metadata } from "next";
import { Discover } from "@/components/discover/discover";
import { ExamplePreview } from "@/components/discover/example-preview";
import { DISCOVER_HREF } from "@/lib/constants";
import { logError } from "@/lib/server/error-log";
import { getCorpusCredits } from "@/lib/server/recs-cache";
import { shareMetadata } from "@/lib/share-metadata";

const TITLE = "Discover Decks: Commander decks from your collection";
const DESCRIPTION =
  "Import your Magic: The Gathering collection and see which Commander (EDH) decks your own cards are closest to, compared with real decks.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: DISCOVER_HREF },
  ...shareMetadata({ title: TITLE, description: DESCRIPTION }),
};

export default async function DiscoverPage() {
  // A failed read credits TopDeck.gg anyway: a credit too many is harmless, a missing one isn't.
  const credits = await getCorpusCredits().catch((error: unknown) => {
    logError({ area: "discover.page.credits", error, level: "warning" });
    return { topdeck: true };
  });
  return <Discover topdeck={credits.topdeck} example={<ExamplePreview />} />;
}
