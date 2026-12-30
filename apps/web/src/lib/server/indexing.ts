import type { CorpusSettings } from "@mtg/core/scoring";
import type { Metadata } from "next";
import { deckListed, DECKS_LISTED_FROM } from "@/lib/deck-indexing";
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

/** An indexed card page and when its content last changed. */
export interface IndexedCard {
  slug: string;
  /** The later of the card's catalog change (`cards.updated_at`) and its corpus stats' (`card_global_stats.computed_at`). */
  lastModified: string;
}

/**
 * The Commander-legal cards whose page is indexed: in at least `fullDecks` corpus decks (`card_global_stats.decks_with`,
 * the count the card page itself checks). Read in pages by slug.
 */
export async function loadIndexedCards(db: PublicClient, settings: Pick<CorpusSettings, "fullDecks">): Promise<IndexedCard[]> {
  const cards: IndexedCard[] = [];
  let after: string | null = null;
  for (;;) {
    let query = db
      .from("cards")
      .select("slug, updated_at, card_global_stats!inner(decks_with, computed_at)")
      .is("deleted_at", null)
      .neq("legal_commander", "not_legal")
      .gte("card_global_stats.decks_with", settings.fullDecks)
      .order("slug")
      .limit(PAGE_ROWS);
    // Keyset paging: each page starts after the last slug, so a late page costs no more than the first.
    if (after !== null) query = query.gt("slug", after);
    const { data, error } = await query;
    if (error) throw new Error(`Loading indexed card slugs failed: ${error.message}`);
    for (const row of data) {
      const { updated_at: updated } = row;
      const { computed_at: computed } = row.card_global_stats;
      cards.push({ slug: row.slug, lastModified: Date.parse(computed) > Date.parse(updated) ? computed : updated });
    }
    const last = data.at(-1);
    if (data.length < PAGE_ROWS || !last) return cards;
    after = last.slug;
  }
}

/** A saved deck's page that search engines are asked to list, and when the deck last changed. */
export interface IndexedDeck {
  path: string;
  lastModified: string;
}

/**
 * The saved decks in the sitemap (`deckListed`, the rule their own pages follow). Read in pages by id, and never put in
 * a server cache: a deck that is hidden, deleted or renamed must leave the list by itself, whichever of the many ways
 * that happened.
 */
export async function loadIndexedDecks(db: PublicClient): Promise<IndexedDeck[]> {
  const decks: IndexedDeck[] = [];
  let after: string | null = null;
  for (;;) {
    let query = db
      .from("decks")
      .select("id, code, name, is_public, card_count, copied_from, created_at, updated_at, commander:cards!decks_commander_1_fkey(slug)")
      .eq("is_public", true)
      .is("copied_from", null)
      .gte("created_at", DECKS_LISTED_FROM)
      .order("id")
      .limit(PAGE_ROWS);
    if (after !== null) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) throw new Error(`Loading the saved decks to list failed: ${error.message}`);
    for (const row of data) {
      const listed = deckListed({
        name: row.name,
        isPublic: row.is_public,
        cardCount: row.card_count,
        hasCommander: row.commander !== null,
        isCopy: row.copied_from !== null,
        createdAt: row.created_at,
      });
      if (listed && row.commander) decks.push({ path: `/decks/${row.commander.slug}/${row.code}`, lastModified: row.updated_at });
    }
    const last = data.at(-1);
    if (data.length < PAGE_ROWS || !last) return decks;
    after = last.id;
  }
}
