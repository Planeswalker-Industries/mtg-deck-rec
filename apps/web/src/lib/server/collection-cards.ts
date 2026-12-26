import type { CardId, CardSet, CollectionCardsResult, CollectionPrintingDetail, PrintingId } from "@mtg/core/contract";
import { fetchCardTags } from "./card-tags";
import { fetchCardRules } from "./card-rules";
import { fetchCardsById, toCardSummary } from "./cards";
import type { PublicClient } from "./supabase";

/**
 * Printing ids per read: each is a 36-character uuid in the query string, so a thousand in one GET would make a URL
 * too long for the API gateway.
 */
const PRINTINGS_PER_READ = 200;

/** Only the tags a card carries itself: an inherited one ("removal-vehicle" on Chaos Warp) misleads a search. */
const OWN_TAG_DEPTH = 0;

/** A card's rules text for the search box: its own, or every face's for a card whose text lives on its faces. */
function searchableText(oracleText: string | null, faces: { oracleText: string }[] | null): string {
  if (oracleText) return oracleText;
  return (faces ?? [])
    .map((face) => face.oracleText)
    .filter(Boolean)
    .join("\n\n");
}

const price = (value: number | string | null): number | null => (value === null ? null : Number(value));

/** The printings asked for, with their set, collector number and price per finish. */
export async function fetchPrintings(db: PublicClient, ids: readonly string[]): Promise<CollectionPrintingDetail[]> {
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += PRINTINGS_PER_READ) chunks.push(unique.slice(i, i + PRINTINGS_PER_READ));
  const reads = await Promise.all(
    chunks.map((chunk) =>
      db
        .from("printings")
        .select("id, card_id, set_code, collector_number, artist, usd, usd_foil, usd_etched")
        .in("id", chunk)
        .is("deleted_at", null),
    ),
  );
  return reads.flatMap(({ data, error }) => {
    if (error) throw new Error(`Loading printings failed: ${error.message}`);
    return data.map((p): CollectionPrintingDetail => ({
      id: p.id as PrintingId,
      cardId: p.card_id as CardId,
      setCode: p.set_code,
      collectorNumber: p.collector_number,
      artist: p.artist,
      prices: { nonfoil: price(p.usd), foil: price(p.usd_foil), etched: price(p.usd_etched) },
    }));
  });
}

/**
 * The collection view's cards with their own functional tag labels and rules text, plus the sets and printings it
 * names. Public catalog data, the same for everyone: which cards someone owns never reaches this, only ids the browser
 * already holds. The reads are independent, so they run together.
 */
export async function loadCollectionCards(
  db: PublicClient,
  cardIds: readonly number[],
  setCodes: readonly string[],
  printingIds: readonly string[] = [],
): Promise<CollectionCardsResult> {
  const codes = [...new Set(setCodes.map((code) => code.toUpperCase()))];
  const [rows, tags, rules, sets, printings] = await Promise.all([
    fetchCardsById(db, cardIds),
    fetchCardTags(db, cardIds),
    fetchCardRules(db, cardIds),
    codes.length === 0
      ? Promise.resolve({ data: [], error: null })
      : db.from("sets").select("code, name, set_type, released_at").in("code", codes),
    fetchPrintings(db, printingIds),
  ]);
  if (sets.error) throw new Error(`Loading sets failed: ${sets.error.message}`);

  const labels = new Map(
    tags.map((t) => [t.cardId as number, t.tags.filter((tag) => tag.depth === OWN_TAG_DEPTH).map((tag) => tag.label)]),
  );
  const texts = new Map(rules.map((r) => [r.cardId as number, searchableText(r.oracleText, r.faces)]));
  return {
    cards: [...rows.values()].map((row) => ({
      card: toCardSummary(row),
      tags: labels.get(row.id) ?? [],
      oracleText: texts.get(row.id) ?? "",
    })),
    sets: (sets.data ?? []).map((s): CardSet => ({ code: s.code, name: s.name, setType: s.set_type, releasedAt: s.released_at })),
    printings,
  };
}
