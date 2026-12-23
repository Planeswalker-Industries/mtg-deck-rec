import { slugify } from "@mtg/core/parse";
import type { NextRequest } from "next/server";
import { deckExportTarget } from "@/lib/deck-export";
import { EXPORT_CONTENT_TYPE } from "@/lib/export-content-type";
import { createAuthClient, getCurrentUser } from "@/lib/server/auth";
import { deckExportEntriesWithPrintings } from "@/lib/server/deck-export";
import { loadDeckPage } from "@/lib/server/deck-page";

/** Used when a deck name has no letters or digits left after slugging (a name of only emoji, say). */
const FALLBACK_FILE_NAME = "deck";

/**
 * A saved deck as a downloadable file: `?format=` names a destination of `DECK_EXPORT_TARGETS`. `txt` is the plain
 * decklist, `csv` has the printing the page shows for each card, and a site's is the list written its way.
 *
 * Goes through the deck page's own loader, so exactly the people who can see the page can download it: its owner
 * always, everyone else only while it is public. A private or missing deck is a plain 404 either way, like the page.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/decks/[commander]/[code]/export">) {
  const target = deckExportTarget(request.nextUrl.searchParams.get("format"));
  if (!target) return new Response("Unknown export format.", { status: 400 });

  const { code } = await ctx.params;
  const db = await createAuthClient();
  const user = await getCurrentUser();
  const deck = await loadDeckPage(db, code, user?.id ?? null);
  if (!deck) return new Response("Deck not found.", { status: 404 });

  const entries = await deckExportEntriesWithPrintings(db, deck);
  // The file name comes from a user-written deck name, so only its slug goes into the header.
  const fileName = `${slugify(deck.name) || FALLBACK_FILE_NAME}.${target.extension}`;

  return new Response(target.format(entries), {
    headers: {
      "Content-Type": EXPORT_CONTENT_TYPE[target.extension],
      "Content-Disposition": `attachment; filename="${fileName}"`,
      // A private deck's contents must never land in a shared cache.
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
