import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { PasteFormPage } from "@/components/deck/paste-form";
import { ToolAbout } from "@/components/deck/tool-about";
import { PageLoading } from "@/components/ui/page-loading";
import { UPGRADE_DECK_HREF } from "@/lib/constants";
import { LINK_SITES_TEXT } from "@/lib/import-guides";
import { RESUME_PARAM } from "@/lib/pending-save";
import { UPGRADE_DESCRIPTION, UPGRADE_TITLE } from "@/lib/seo-text";
import { shareMetadata } from "@/lib/share-metadata";

const ABOUT_LINES = [
  `Paste a Commander decklist, or a link from ${LINK_SITES_TEXT}.`,
  "Get cards to add and cut, and swaps that do the same job, ranked by what real decks with your commander play.",
  "Import your collection to use cards you own, and set a budget.",
];

/**
 * The canonical always names the bare address. Tracking parameters keep just that; a visitor's own state in the query (a
 * step to resume) makes the address one visitor's, so it stays out of the index.
 */
export async function generateMetadata({ searchParams }: PageProps<"/upgrade">): Promise<Metadata> {
  const visitorState = RESUME_PARAM in (await searchParams);
  return {
    title: UPGRADE_TITLE,
    description: UPGRADE_DESCRIPTION,
    alternates: { canonical: UPGRADE_DECK_HREF },
    ...(visitorState ? { robots: { index: false, follow: true } } : {}),
    ...shareMetadata({ title: UPGRADE_TITLE, description: UPGRADE_DESCRIPTION }),
  };
}

export default function UpgradePage() {
  return (
    // The form reads its query in the browser.
    <Suspense fallback={<PageLoading shape="form" label="Loading the deck tool" />}>
      <PasteFormEntry />
    </Suspense>
  );
}

/** Rendered at request time, as the page's metadata is: it reads the query (`generateMetadata`). */
async function PasteFormEntry() {
  await connection();
  return <PasteFormPage about={<ToolAbout id="tool-about" title="How does the Upgrade Tool work?" lines={ABOUT_LINES} />} />;
}
