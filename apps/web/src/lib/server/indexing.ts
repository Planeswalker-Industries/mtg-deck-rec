import type { CorpusSettings } from "@mtg/core/scoring";
import type { Metadata } from "next";
import type { PublicClient } from "./supabase";

/**
 * Which card and commander pages ask search engines to index them. A page built from a handful of decks repeats one
 * player's list as "most played" and reads as thin, mass-produced content, which Google demotes for the whole site.
 * The bar is the corpus's own: as many decks as a commander needs before its rankings count as full confidence
 * (`app_config.corpus.fullDecks`). Below it a page still renders and its links are followed; it just stays out of the
 * index and out of the sitemap, and comes back by itself as decks arrive.
 */
export function indexedByDecks(deckCount: number, { fullDecks }: Pick<CorpusSettings, "fullDecks">): boolean {
  return deckCount >= fullDecks;
}

/** A page under the bar: out of the index, its links still followed. */
export const NOT_INDEXED: Metadata["robots"] = { index: false, follow: true };

/** PostgREST's max_rows (supabase/config.toml): a longer read comes back cut to this, so the list reads in pages. */
const PAGE_ROWS = 1000;

/**
 * Slugs of the Commander-legal cards whose page is indexed: in at least `fullDecks` corpus decks
 * (`card_global_stats.decks_with`, the count the card page itself checks). Read in pages by slug.
 */
export async function loadIndexedCardSlugs(db: PublicClient, settings: Pick<CorpusSettings, "fullDecks">): Promise<string[]> {
  const slugs: string[] = [];
  let after: string | null = null;
  for (;;) {
    let query = db
      .from("cards")
      .select("slug, card_global_stats!inner(decks_with)")
      .is("deleted_at", null)
      .neq("legal_commander", "not_legal")
      .gte("card_global_stats.decks_with", settings.fullDecks)
      .order("slug")
      .limit(PAGE_ROWS);
    // Keyset paging: each page starts after the last slug, so a late page costs no more than the first.
    if (after !== null) query = query.gt("slug", after);
    const { data, error } = await query;
    if (error) throw new Error(`Loading indexed card slugs failed: ${error.message}`);
    for (const row of data) slugs.push(row.slug);
    const last = data.at(-1);
    if (data.length < PAGE_ROWS || !last) return slugs;
    after = last.slug;
  }
}
