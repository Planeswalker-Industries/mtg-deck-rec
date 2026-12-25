import type { CardId } from "@mtg/core/contract";
import { collectionValue, ownedPrintings, printingImages, type OwnedPrinting } from "@mtg/core/collection";
import { sharedCollection } from "./account-collection";
import { fetchCardsById, pricesCheckedAt, toCardSummary } from "./cards";
import { fetchPrintings } from "./collection-cards";
import type { PublicClient } from "./supabase";

/** Cards on the preview's image: a row of four portraits. */
const PREVIEW_CARDS = 4;
/** Cards read for it: a few more than shown, for any whose printing has no art or no artist to credit. */
const PREVIEW_CANDIDATES = 2 * PREVIEW_CARDS;

export interface CollectionPreview {
  copies: number;
  /** As the collection's page adds it up, in USD; 0 when nothing in it has a price. */
  valueUsd: number;
  /** When the prices were last checked. */
  asOf: string | null;
  /** The most valuable cards' art, each in the printing owned, dearest first. */
  arts: { url: string; artist: string }[];
}

/**
 * What a shared collection's link preview says and shows; null when the code is unknown or not shared. Only what the
 * link's own page shows anyone: never the owner's name.
 */
export async function loadCollectionPreview(db: PublicClient, code: string): Promise<CollectionPreview | null> {
  const shared = await sharedCollection(db, code);
  if (!shared) return null;
  const { entries } = shared;
  const [found, asOf] = await Promise.all([
    fetchPrintings(
      db,
      entries.flatMap((entry) => entry.printings.flatMap((p) => p.printingId ?? [])),
    ),
    pricesCheckedAt(db),
  ]);
  const details = new Map(found.map((printing) => [printing.id as string, printing]));
  // Only copies with no known printing go by their card's own price, so only those cards are read for it.
  const unplaced = entries.filter((entry) => entry.printings.some((p) => p.printingId === null || !details.has(p.printingId)));
  const priced = await fetchCardsById(
    db,
    unplaced.map((entry) => entry.cardId),
  );
  const cards = entries.map((entry): { cardId: CardId; printings: OwnedPrinting[] } => {
    const row = priced.get(entry.cardId);
    return {
      cardId: entry.cardId,
      printings: ownedPrintings(entry.printings, details, row ? (toCardSummary(row).price?.usd ?? null) : null),
    };
  });

  // Each card's printings come dearest first, so its first is the copy that ranks it.
  const dearest = cards
    .flatMap(({ cardId, printings: [first] }) => (first && first.price !== null ? [{ cardId, printing: first, price: first.price }] : []))
    .sort((a, b) => b.price - a.price || a.cardId - b.cardId)
    .slice(0, PREVIEW_CANDIDATES);
  const rows = await fetchCardsById(
    db,
    dearest.map((card) => card.cardId),
  );
  const arts = dearest.flatMap(({ cardId, printing }) => {
    const card = rows.get(cardId);
    if (!card) return [];
    // As the collection page's header: the printing's art when its artist is known, else the card's own.
    const own = printing.printingId !== null && printing.artist !== null;
    const { images } = toCardSummary(card);
    const url = (own ? printingImages(images, printing.printingId) : images)?.front.artCrop;
    const artist = own ? printing.artist : card.artist;
    return url && artist ? [{ url, artist }] : [];
  });
  return {
    copies: entries.reduce((sum, entry) => sum + entry.quantity, 0),
    valueUsd: collectionValue(cards.map((card) => card.printings)),
    asOf,
    arts: arts.slice(0, PREVIEW_CARDS),
  };
}
