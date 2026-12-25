import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SourceLinks } from "@/components/cards/deck-sources";
import { GuestTable } from "@/components/game-night/guest-table";
import { PageLoading } from "@/components/ui/page-loading";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { displayName } from "@/lib/cards";
import { tableCodes } from "@mtg/core/collection";
import { createAuthClient, getCurrentUser } from "@/lib/server/auth";
import { loadTable } from "@/lib/server/game-night";
import { getCorpusCredits } from "@/lib/server/recs-cache";
import { createPublicClient } from "@/lib/server/supabase";
import { shareMetadata } from "@/lib/share-metadata";

/** Never indexed: a table is a link between friends. */
const ROBOTS: Metadata["robots"] = { index: false, follow: false };
const TITLE = "Pick your deck for game night";

/** The preview reads the table as a stranger, so a private deck never reaches it. */
export async function generateMetadata({ params }: PageProps<"/game-night/[codes]">): Promise<Metadata> {
  const codes = tableCodes((await params).codes);
  const table = codes && (await loadTable(createPublicClient(), codes, null));
  if (!table) return { robots: ROBOTS };
  const names = table.seats.map((seat) => seat.commanders.map(displayName).join(" and ") || seat.name);
  const description = `${names.join(" · ")}. Which one are you playing?`;
  return { robots: ROBOTS, title: TITLE, description, ...shareMetadata({ title: TITLE, description, image: "opengraph-image" }) };
}

export default function TablePage({ params }: PageProps<"/game-night/[codes]">) {
  return (
    <Suspense fallback={<PageLoading shape="grid" label="Loading the table" />}>
      <SavedTablePage params={params} />
    </Suspense>
  );
}

async function SavedTablePage({ params }: Pick<PageProps<"/game-night/[codes]">, "params">) {
  const codes = tableCodes((await params).codes);
  if (!codes) notFound();
  const user = await getCurrentUser();
  const [table, credits] = await Promise.all([
    loadTable(await createAuthClient(), codes, user?.id ?? null),
    // A credit too many is harmless, a missing one isn't.
    getCorpusCredits().catch(() => ({ topdeck: true })),
  ]);
  if (!table) notFound();
  return (
    <div className={SHEET_STACK}>
      <GuestTable
        isHost={table.isHost}
        missing={table.missing}
        seats={table.seats.map(({ key, code, name, commanders, bracket, keyCards, deckPath, isPublic, rules }) => ({
          key,
          code,
          name,
          commanders,
          bracket,
          keyCards,
          deckPath,
          isPublic,
          ...(rules ? { rules } : {}),
        }))}
      />
      <Sheet as="p" padding="note" className="text-sm text-muted-foreground">
        Key cards from <SourceLinks topdeck={credits.topdeck} />
      </Sheet>
    </div>
  );
}
