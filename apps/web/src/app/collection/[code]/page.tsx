import type { Metadata } from "next";
import { Suspense } from "react";
import { SharedCollectionView } from "@/components/collection/collection-view";
import { getCollectionPreview } from "@/lib/server/recs-cache";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { shareMetadata } from "@/lib/share-metadata";
import { PageLoading } from "@/components/ui/page-loading";

/** Never indexed: a collection is shared by its link, not found through search. */
const ROBOTS: Metadata["robots"] = { index: false, follow: false };

/**
 * Someone's shared collection, read-only. proxy.ts answers a link that isn't shared with a real 404 and sends the
 * owner to /collection, so the page only renders for a visitor with a working link. The link preview says
 * the collection's size and value and shows its most valuable cards, never its owner's name.
 */
export async function generateMetadata({ params }: PageProps<"/collection/[code]">): Promise<Metadata> {
  const { code } = await params;
  const preview = await getCollectionPreview(code);
  if (preview === null) return { title: "Shared collection", robots: ROBOTS };
  const { copies, valueUsd, asOf, arts } = preview;
  const cards = `${copies.toLocaleString("en-US")} card${copies === 1 ? "" : "s"}`;
  // The preview speaks for the owner, who is the one sharing it; the browser's tab names what the visitor is looking at.
  const shared = "View my Magic: The Gathering collection on Spell Chasm!";
  const description = valueUsd > 0 ? `${cards} worth ${formatUsd(valueUsd)}${asOfSuffix(asOf)}` : cards;
  return {
    title: `A collection of ${cards}`,
    description,
    robots: ROBOTS,
    ...shareMetadata({ title: shared, description, image: arts.length > 0 ? "opengraph-image" : undefined }),
  };
}

export default function SharedCollectionPage({ params }: PageProps<"/collection/[code]">) {
  return (
    <Suspense fallback={<PageLoading shape="grid" label="Loading the collection" view="collection" />}>
      <SharedCollection params={params} />
    </Suspense>
  );
}

async function SharedCollection({ params }: Pick<PageProps<"/collection/[code]">, "params">) {
  const { code } = await params;
  return <SharedCollectionView code={code} />;
}
