import { Suspense, type ReactNode } from "react";
import { DeckSessionProvider } from "@/components/deck/deck-session";
import { PageLoading } from "@/components/ui/page-loading";

/** Over every page of the deck tool, so the deck a player is working on stays as they go from one to another. */
export default function DeckToolLayout({ children }: { children: ReactNode }) {
  return (
    // The session reads the address, and search params are request-time data under cacheComponents.
    <Suspense fallback={<PageLoading shape="form" label="Loading the deck tool" />}>
      <DeckSessionProvider>{children}</DeckSessionProvider>
    </Suspense>
  );
}
