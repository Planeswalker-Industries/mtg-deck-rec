import type { CardImages, CardSummary, CollectionPrintingCopies, CollectionPrintingDetail, Finish, PrintingChoice, PrintingId } from '../contract';

/** Copies of a card in one printing and finish, with what the collection page shows of it. */
export interface OwnedPrinting {
  /** null for copies matched by name alone. */
  printingId: PrintingId | null;
  finish: Finish;
  quantity: number;
  /** Upper case; null for copies matched by name alone, or a printing the catalog no longer has. */
  setCode: string | null;
  collectorNumber: string | null;
  /** Who painted this printing's art; null when unknown (or for copies matched by name alone). */
  artist: string | null;
  /**
   * One copy in USD: the printing's price at this finish (null when Scryfall has none), or for copies with no known
   * printing the card's own estimate.
   */
  price: number | null;
}

/**
 * A card's owned printings, each priced at its finish, most valuable first (unpriced last, then most copies). The
 * first is what the collection page shows when the player hasn't chosen one. `cardPrice` is the card's own estimate,
 * for copies matched by name alone and printings the catalog no longer has.
 */
export function ownedPrintings(
  copies: readonly CollectionPrintingCopies[],
  details: ReadonlyMap<string, CollectionPrintingDetail>,
  cardPrice: number | null,
): OwnedPrinting[] {
  return copies
    .map((c): OwnedPrinting => {
      const detail = c.printingId === null ? undefined : details.get(c.printingId);
      return {
        printingId: c.printingId,
        finish: c.finish,
        quantity: c.quantity,
        setCode: detail?.setCode ?? null,
        collectorNumber: detail?.collectorNumber ?? null,
        artist: detail?.artist ?? null,
        price: detail ? detail.prices[c.finish] : cardPrice,
      };
    })
    .toSorted((a, b) => {
      if (a.price !== b.price) {
        if (a.price === null) return 1;
        if (b.price === null) return -1;
        return b.price - a.price;
      }
      return b.quantity - a.quantity;
    });
}

/** The printing the page shows: the player's choice while they still own it, else the most valuable. */
export function shownPrinting(owned: readonly OwnedPrinting[], preferred: PrintingChoice | null | undefined): OwnedPrinting | undefined {
  const chosen = preferred && owned.find((p) => p.printingId === preferred.printingId && p.finish === preferred.finish);
  return chosen || owned[0];
}

/** What a collection is worth: every copy at its own printing's price; copies with no price count nothing. */
export function collectionValue(cards: readonly (readonly OwnedPrinting[])[]): number {
  return cards.flat().reduce((sum, p) => sum + (p.price ?? 0) * p.quantity, 0);
}

/** A Scryfall image URL's face, id-sharded folders and id: `/front/f/c/<uuid>.jpg`, before the cache-busting query. */
const SCRYFALL_IMAGE_PATH = /\/(front|back)\/[0-9a-f]\/[0-9a-f]\/[0-9a-f-]{36}\.jpg(\?.*)?$/;

/**
 * The same image of another printing: Scryfall keeps every printing's images at one path pattern keyed by its id, so
 * the card's own URL is rewritten rather than stored per printing. A URL of another shape is left as it is.
 */
export function printingImageUrl(url: string, printingId: string): string {
  return url.replace(SCRYFALL_IMAGE_PATH, (_, face: string) => `/${face}/${printingId[0]}/${printingId[1]}/${printingId}.jpg`);
}

/** A card's images as they look on one of its printings. */
export function printingImages(images: CardImages | null, printingId: PrintingId | null): CardImages | null {
  if (!images || printingId === null) return images;
  const set = (s: CardImages['front']) => ({
    small: printingImageUrl(s.small, printingId),
    normal: printingImageUrl(s.normal, printingId),
    large: printingImageUrl(s.large, printingId),
    artCrop: printingImageUrl(s.artCrop, printingId),
  });
  return { front: set(images.front), back: images.back ? set(images.back) : null };
}

/** The printing a card shows (v51): its id, and who painted its art (null when the catalog hasn't recorded it). */
export interface CardPrinting {
  printingId: PrintingId;
  artist: string | null;
}

/**
 * A card as one of its printings shows it: that printing's images and artist. Prices stay the card's. An unknown
 * artist drops the card's own, which painted other art.
 */
export function cardAsPrinting(card: CardSummary, printing: CardPrinting | undefined): CardSummary {
  if (!printing) return card;
  const { artist: _cardArtist, ...rest } = card;
  return { ...rest, images: printingImages(card.images, printing.printingId), ...(printing.artist ? { artist: printing.artist } : {}) };
}
