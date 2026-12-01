import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { DeckAssemble } from "@/components/decks/deck-assemble";
import { createAuthClient, getCurrentUser } from "@/lib/server/auth";
import { loadDeckPage } from "@/lib/server/deck-page";
import { createPublicClient } from "@/lib/server/supabase";

/** Never indexed, like the deck page it belongs to: it is for the player at the table, not for search results. */
const ROBOTS: Metadata["robots"] = { index: false, follow: false };

/**
 * The title reads the deck as a stranger (no viewer), as the deck page's does, so a private deck's name never reaches
 * the head, even for its owner.
 */
export async function generateMetadata({ params }: PageProps<"/decks/[commander]/[code]/assemble">): Promise<Metadata> {
  const { code } = await params;
  const deck = await loadDeckPage(createPublicClient(), code, null);
  if (!deck) return { robots: ROBOTS, title: "Assemble deck" };
  return { robots: ROBOTS, title: `Assemble ${deck.name}` };
}

/**
 * A saved deck as a checklist for pulling its cards out of a collection, for anyone who can see the deck. A private
 * deck 404s for a stranger as the deck page does: signed out, proxy.ts answers a real 404; signed in, the page renders
 * the not-found body.
 */
export default function AssemblePage({ params }: PageProps<"/decks/[commander]/[code]/assemble">) {
  return (
    <Suspense
      fallback={
        <p role="status" className="text-sm text-muted-foreground">
          Loading deck…
        </p>
      }
    >
      <Assemble params={params} />
    </Suspense>
  );
}

async function Assemble({ params }: Pick<PageProps<"/decks/[commander]/[code]/assemble">, "params">) {
  const { code } = await params;
  const user = await getCurrentUser();
  const deck = await loadDeckPage(await createAuthClient(), code, user?.id ?? null);
  if (!deck) notFound();

  return (
    <DeckAssemble
      code={deck.code}
      commanderSlug={deck.commanderSlug}
      name={deck.name}
      commanders={deck.commanders}
      groups={deck.groups}
    />
  );
}
