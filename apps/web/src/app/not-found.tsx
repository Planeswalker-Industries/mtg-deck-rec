import type { Metadata } from "next";
import Link from "next/link";
import { SEAL_BUTTON, SEAL_OUTLINE_BUTTON, PAGE_TITLE } from "@/lib/constants";
import { Sheet } from "@/components/ui/sheet";

export const metadata: Metadata = {
  title: "Page not found",
  description: "Nothing lives at this address. Look up a card or commander, or paste a decklist for recommendations.",
};

export default function NotFound() {
  return (
    <Sheet aria-labelledby="not-found-heading" className="flex flex-col gap-4 max-w-prose">
      <h1 id="not-found-heading" className={PAGE_TITLE}>
        Page not found
      </h1>
      <p className="text-muted-foreground">
        Nothing lives at this address. Check the spelling of the card or commander, or paste your decklist to get recommendations.
      </p>
      <div className="flex flex-wrap gap-2">
        <Link href="/upgrade" className={SEAL_BUTTON}>
          Upgrade a deck
        </Link>
        <Link href="/" className={SEAL_OUTLINE_BUTTON}>
          Home
        </Link>
      </div>
    </Sheet>
  );
}
