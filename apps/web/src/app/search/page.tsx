import type { Metadata } from "next";
import { Suspense } from "react";
import { SearchResults } from "@/components/search/search-results";
import { PageLoading } from "@/components/ui/page-loading";
import { SEARCH_HREF } from "@/lib/constants";
import { NOT_INDEXED } from "@/lib/server/indexing";

// Out of the index: every search is its own address, and card and commander pages are what should rank.
export const metadata: Metadata = {
  title: "Search cards",
  alternates: { canonical: SEARCH_HREF },
  robots: NOT_INDEXED,
};

export default function SearchPage() {
  return (
    // The search is in the address (`?q=`), which is request-time data under cacheComponents.
    <Suspense fallback={<PageLoading shape="grid" view="search" label="Loading search" />}>
      <SearchResults />
    </Suspense>
  );
}
