import type { Metadata } from "next";
import { Suspense } from "react";
import { CollectionView } from "@/components/collection/collection-view";
import { RecentDecks } from "@/components/collection/recent-decks";
import { SHEET_STACK } from "@/components/ui/sheet";

export const metadata: Metadata = {
  title: "My collection",
  description: "Browse your Magic collection by name, what cards do, color and set.",
  // A collection is personal; nothing here is worth indexing.
  robots: { index: false, follow: true },
};

export default function CollectionPage() {
  return (
    <div className={SHEET_STACK}>
      {/* Reads the signed-in player's decks: streams in under the header without holding the collection back. */}
      <Suspense fallback={null}>
        <RecentDecks />
      </Suspense>
      <CollectionView />
    </div>
  );
}
