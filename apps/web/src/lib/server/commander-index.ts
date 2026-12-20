import { maskToIdentity } from "@mtg/core/commander";
import type { CardId, CardSummary, ColorIdentity } from "@mtg/core/contract";
import { displayName } from "../cards";
import { fetchCardsById, toCardSummary } from "./cards";
import type { PublicClient } from "./supabase";
import { INDEX_LETTERS, indexLetterOf, type IndexLetter } from "../commander-letters";

/** PostgREST's max_rows (supabase/config.toml): a longer read comes back cut to this, so the index reads in pages. */
const PAGE_ROWS = 1000;
/** Commanders on the /commanders grid: four rows of six on a desktop, enough to be a hub without a long scroll. */
export const POPULAR_COMMANDERS = 24;
/**
 * Commander keys the build start's Popular commanders looks through for the ones a collection owns: deep enough that a
 * modest collection still finds a row's worth, small enough to ride along in the page (ids and counts only).
 */
export const BUILD_POPULAR_POOL = 100;

/** One commander key (a commander, or a pair) with a page. */
export interface CommanderIndexEntry {
  slug: string;
  /** Front-face names, a pair joined with "and". */
  name: string;
  identity: ColorIdentity;
  deckCount: number;
  /** When its page's stats were last recomputed (`commander_stats.computed_at`, rewritten only when they change). */
  computedAt: string;
  /** The first commander's card, whose image stands for the key. */
  leadId: number;
  /** The second commander's card, for a pair. */
  partnerId: number | null;
  /** The second commander's front-face name, for a pair. */
  partner: string | null;
}

/** A popular commander's tile: the first commander's card, its partner's name and card, its deck count. */
export interface PopularCommander {
  slug: string;
  card: CardSummary;
  partner: string | null;
  partnerCard: CardSummary | null;
  deckCount: number;
}

/** A most-built commander key by its commanders' card ids alone, for matching against a collection. */
export interface PopularKey {
  slug: string;
  /** Every commander of the key: one, or both of a pair. */
  ids: CardId[];
  deckCount: number;
}

/**
 * The build start's Popular commanders: the /commanders hub's most-built keys with their cards (the tiles everyone
 * sees), and a deeper pool of keys by card id, from which a collection's tiles are the ones it owns.
 */
export interface BuildPopular {
  commanders: PopularCommander[];
  pool: PopularKey[];
  /** Whether TopDeck.gg's decks count in the corpus, for the section's credit line (`getCorpusCredits`). */
  topdeck: boolean;
}

/** "A // B" names show their front face, as on every other page. */
const frontName = (name: string) => displayName({ name });

/** A key's name for lists and links: "X", or "X and Y" for a pair. */
export function commanderKeyName(first: string, second: string | null): string {
  return second === null ? frontName(first) : `${frontName(first)} and ${frontName(second)}`;
}

const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Each letter's commanders, by name; every letter is present, empty ones included. */
export function groupByLetter(entries: readonly CommanderIndexEntry[]): Record<IndexLetter, CommanderIndexEntry[]> {
  const groups = Object.fromEntries(INDEX_LETTERS.map((letter) => [letter, [] as CommanderIndexEntry[]])) as Record<
    IndexLetter,
    CommanderIndexEntry[]
  >;
  for (const entry of entries) groups[indexLetterOf(entry.slug)].push(entry);
  for (const letter of INDEX_LETTERS) groups[letter].sort((a, b) => byName.compare(a.name, b.name) || a.slug.localeCompare(b.slug));
  return groups;
}

/** How many commanders each letter holds. */
export function letterCounts(slugs: readonly string[]): Record<IndexLetter, number> {
  const counts = Object.fromEntries(INDEX_LETTERS.map((letter) => [letter, 0])) as Record<IndexLetter, number>;
  for (const slug of slugs) counts[indexLetterOf(slug)] += 1;
  return counts;
}

/** The most-built commander keys, most decks first; ties by slug so the grid doesn't reshuffle between reads. */
export function topByDeckCount(entries: readonly CommanderIndexEntry[], limit: number): CommanderIndexEntry[] {
  return [...entries].sort((a, b) => b.deckCount - a.deckCount || a.slug.localeCompare(b.slug)).slice(0, limit);
}

/**
 * Every commander key with at least one deck of its own, which is every commander page there is: the letter pages list
 * them all, and the sitemap takes the ones that are indexed (`indexedByDecks`). Read in pages by slug, the response cap
 * being smaller than the set.
 */
export async function loadCommanderIndex(db: PublicClient): Promise<CommanderIndexEntry[]> {
  const entries: CommanderIndexEntry[] = [];
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await db
      .from("commander_keys")
      .select(
        "slug, color_identity, commander_1, commander_2, c1:cards!commander_keys_commander_1_fkey(name), c2:cards!commander_keys_commander_2_fkey(name), commander_stats!inner(deck_count, computed_at)",
      )
      .gt("commander_stats.deck_count", 0)
      .order("slug")
      .range(from, from + PAGE_ROWS - 1);
    if (error) throw new Error(`Loading the commander index failed: ${error.message}`);
    for (const row of data) {
      // A required foreign key, so always present (soft-deleted commanders included: their pages still render); the
      // check only narrows the embed's type.
      if (!row.c1) continue;
      entries.push({
        slug: row.slug,
        name: commanderKeyName(row.c1.name, row.c2?.name ?? null),
        identity: maskToIdentity(row.color_identity),
        deckCount: row.commander_stats.deck_count,
        computedAt: row.commander_stats.computed_at,
        leadId: row.commander_1,
        partnerId: row.commander_2,
        partner: row.c2 ? frontName(row.c2.name) : null,
      });
    }
    if (data.length < PAGE_ROWS) return entries;
  }
}

/**
 * The `limit` most-built commander keys, in one read from their stats (the build start needs the top hundred, not the
 * whole index's five thousand in pages). Same entries as `loadCommanderIndex`.
 */
export async function loadMostBuiltCommanders(db: PublicClient, limit: number): Promise<CommanderIndexEntry[]> {
  const { data, error } = await db
    .from("commander_stats")
    .select(
      "deck_count, computed_at, commander_keys!inner(slug, color_identity, commander_1, commander_2, c1:cards!commander_keys_commander_1_fkey(name), c2:cards!commander_keys_commander_2_fkey(name))",
    )
    .gt("deck_count", 0)
    .order("deck_count", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Loading the most-built commanders failed: ${error.message}`);
  return data.flatMap((row): CommanderIndexEntry[] => {
    const key = row.commander_keys;
    // As in `loadCommanderIndex`: always present, the check only narrows the embed's type.
    if (!key.c1) return [];
    return [
      {
        slug: key.slug,
        name: commanderKeyName(key.c1.name, key.c2?.name ?? null),
        identity: maskToIdentity(key.color_identity),
        deckCount: row.deck_count,
        computedAt: row.computed_at,
        leadId: key.commander_1,
        partnerId: key.commander_2,
        partner: key.c2 ? frontName(key.c2.name) : null,
      },
    ];
  });
}

/** Every commander of a key, the first one first. */
const keyIds = (entry: CommanderIndexEntry): CardId[] =>
  (entry.partnerId === null ? [entry.leadId] : [entry.leadId, entry.partnerId]).map((id) => id as CardId);

/**
 * The most-built commander keys with their commanders' cards, for the /commanders grid and the build start. A key
 * whose card the catalog no longer has is left out.
 */
export async function loadPopularCommanders(db: PublicClient, entries: readonly CommanderIndexEntry[]): Promise<PopularCommander[]> {
  const top = topByDeckCount(entries, POPULAR_COMMANDERS);
  const rows = await fetchCardsById(db, top.flatMap(keyIds));
  return top.flatMap((entry): PopularCommander[] => {
    const row = rows.get(entry.leadId);
    const partnerRow = entry.partnerId === null ? null : rows.get(entry.partnerId);
    if (!row || partnerRow === undefined) return [];
    return [
      {
        slug: entry.slug,
        card: toCardSummary(row),
        partner: entry.partner,
        partnerCard: partnerRow && toCardSummary(partnerRow),
        deckCount: entry.deckCount,
      },
    ];
  });
}

/** The most-built commander keys by card id, for the build start's collection tiles (`BuildPopular.pool`). */
export const popularKeys = (entries: readonly CommanderIndexEntry[]): PopularKey[] =>
  topByDeckCount(entries, BUILD_POPULAR_POOL).map((entry) => ({ slug: entry.slug, ids: keyIds(entry), deckCount: entry.deckCount }));
