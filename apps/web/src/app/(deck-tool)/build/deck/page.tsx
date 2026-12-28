import type { Metadata } from "next";
import { BuiltDeckPage } from "@/components/deck/build/built-deck-page";
import { BUILD_DESCRIPTION, BUILD_TITLE } from "@/lib/seo-text";
import { creditsTopdeck } from "@/lib/server/topdeck-credit";

/** One visitor's own deck, which only their browser holds: out of the index, and no canonical, which would argue with that. */
export const metadata: Metadata = {
  title: BUILD_TITLE,
  description: BUILD_DESCRIPTION,
  robots: { index: false, follow: true },
};

export default async function BuiltPage() {
  return <BuiltDeckPage topdeck={await creditsTopdeck()} />;
}
