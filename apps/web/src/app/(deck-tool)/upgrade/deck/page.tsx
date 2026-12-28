import type { Metadata } from "next";
import { RoundPage } from "@/components/deck/round-page";
import { UPGRADE_DESCRIPTION, UPGRADE_TITLE } from "@/lib/seo-text";
import { creditsTopdeck } from "@/lib/server/topdeck-credit";

/** One visitor's own deck, which only their browser holds: out of the index, and no canonical, which would argue with that. */
export const metadata: Metadata = {
  title: UPGRADE_TITLE,
  description: UPGRADE_DESCRIPTION,
  robots: { index: false, follow: true },
};

export default async function UpgradeRoundPage() {
  return <RoundPage topdeck={await creditsTopdeck()} />;
}
