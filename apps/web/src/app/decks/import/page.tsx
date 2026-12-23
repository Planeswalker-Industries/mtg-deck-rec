import type { Metadata } from "next";
import { Suspense } from "react";
import { DeckImport } from "@/components/decks/deck-import";
import { PageLoading } from "@/components/ui/page-loading";
import { RESUME_PARAM, RESUME_SAVE } from "@/lib/pending-save";
import { getCurrentUser } from "@/lib/server/auth";

export const metadata: Metadata = {
  title: "Import a deck",
  description: "Bring a Commander deck from another site or app into your decks.",
  // The way into a player's own decks, like My decks: nothing here for a search result.
  robots: { index: false, follow: true },
};

export default function DeckImportPage({ searchParams }: PageProps<"/decks/import">) {
  return (
    <Suspense fallback={<PageLoading shape="form" label="Loading deck import" />}>
      <DeckImportEntry searchParams={searchParams} />
    </Suspense>
  );
}

async function DeckImportEntry({ searchParams }: Pick<PageProps<"/decks/import">, "searchParams">) {
  const [query, user] = await Promise.all([searchParams, getCurrentUser()]);
  return <DeckImport signedIn={user !== null} resumeSave={query[RESUME_PARAM] === RESUME_SAVE} />;
}
