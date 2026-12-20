import {
  cardSearchText,
  matchesSet,
  ownedPrintings,
  printingImages,
  shownPrinting,
  type OwnedPrinting,
  type SetFilter,
} from "@mtg/core/collection";
import type {
  CardSummary,
  CollectionCardDetail,
  CollectionEntry,
  CollectionPrintingCopies,
  CollectionPrintingDetail,
  Finish,
  IsoDateTime,
  PrintingChoice,
} from "@mtg/core/contract";
import { displayName } from "@/lib/cards";

/** Stands in for a price's as-of time where the card had none of its own: the page never shows the date. */
const NO_AS_OF = new Date(0).toISOString() as IsoDateTime;

/** One card in the view: the card as shown, what the search reads, how many copies, and the printings they are. */
export interface CollectionViewItem {
  /** The card as the catalog has it. */
  catalogCard: CardSummary;
  /** The card as the page shows it: the shown printing's images and its price at its finish. */
  card: CardSummary;
  tags: string[];
  oracleText: string;
  /** What the search box reads (cardSearchText), built once. */
  searchText: string;
  quantity: number;
  setCodes: string[];
  /** Owned printings, most valuable first. */
  printings: OwnedPrinting[];
  /** The printing shown: the player's choice while they still own it, else the most valuable. */
  shown: OwnedPrinting | undefined;
  /** The player's choice, kept even while it isn't owned so a later import brings it back. */
  preferred: PrintingChoice | null;
}

/** The card as one of its printings shows it. */
function showAs(card: CardSummary, shown: OwnedPrinting | undefined): CardSummary {
  if (!shown) return card;
  return {
    ...card,
    images: printingImages(card.images, shown.printingId),
    price: shown.price === null ? null : { usd: shown.price, finish: shown.finish, asOf: card.price?.asOf ?? NO_AS_OF, source: "scryfall" },
  };
}

/** Rebuilds what follows from the copies and the choice: the printings, the shown one, the card as shown. */
function derive(
  base: Omit<CollectionViewItem, "card" | "printings" | "shown" | "quantity">,
  copies: readonly CollectionPrintingCopies[],
  details: ReadonlyMap<string, CollectionPrintingDetail>,
): CollectionViewItem {
  const printings = ownedPrintings(copies, details, base.catalogCard.price?.usd ?? null);
  const shown = shownPrinting(printings, base.preferred);
  return {
    ...base,
    printings,
    shown,
    card: showAs(base.catalogCard, shown),
    quantity: copies.reduce((n, c) => n + c.quantity, 0),
  };
}

/** The printings an item's copies are, as the contract carries them. */
const copiesOf = (item: CollectionViewItem): CollectionPrintingCopies[] =>
  item.printings.map((p) => ({ printingId: p.printingId, finish: p.finish, quantity: p.quantity }));

/** The details an item's printings were built from, so a rebuild prices them the same. */
function detailsOf(item: CollectionViewItem): Map<string, CollectionPrintingDetail> {
  const details = new Map<string, CollectionPrintingDetail>();
  for (const p of item.printings) {
    if (p.printingId === null || p.setCode === null) continue;
    const known = details.get(p.printingId) ?? {
      id: p.printingId,
      cardId: item.catalogCard.id,
      setCode: p.setCode,
      collectorNumber: p.collectorNumber ?? "",
      artist: p.artist,
      prices: { nonfoil: null, foil: null, etched: null },
    };
    details.set(p.printingId, { ...known, prices: { ...known.prices, [p.finish]: p.price } });
  }
  return details;
}

/** A collection entry with its card filled in. */
export function viewItem(
  detail: CollectionCardDetail,
  entry: CollectionEntry,
  details: ReadonlyMap<string, CollectionPrintingDetail>,
): CollectionViewItem {
  const { card, tags, oracleText } = detail;
  const shownName = displayName(card);
  return derive(
    {
      catalogCard: card,
      tags,
      oracleText,
      searchText: cardSearchText({
        name: shownName === card.name ? card.name : `${shownName} ${card.name}`,
        typeLine: card.typeLine,
        keywords: card.keywords,
        tags,
        oracleText,
      }),
      setCodes: entry.setCodes,
      preferred: entry.preferred ?? null,
    },
    // Entries saved before v45 have no printings: their copies count as matched by name alone.
    entry.printings ?? [{ printingId: null, finish: "nonfoil", quantity: entry.quantity }],
    details,
  );
}

/** The item showing another of its printings (or, with null, the most valuable). */
export function withPrinting(item: CollectionViewItem, choice: PrintingChoice | null): CollectionViewItem {
  return derive({ ...item, preferred: choice }, copiesOf(item), detailsOf(item));
}

/** Restrict the view to copies that satisfy both filters together, keeping the original preference intact. */
export function matchingCopies(
  item: CollectionViewItem,
  finish: Finish | "all",
  set: SetFilter,
  majorCodes: ReadonlySet<string>,
): CollectionViewItem | null {
  if (finish === "all" && set.kind === "all") return item;
  // Some older entries have set codes on the card but no details per printing.
  const checkSet = set.kind !== "all" && item.printings.some((p) => p.setCode !== null);
  if (!checkSet && !matchesSet(item.setCodes, set, majorCodes)) return null;
  const printings = item.printings.filter(
    (p) => (finish === "all" || p.finish === finish) && (!checkSet || (p.setCode !== null && matchesSet([p.setCode], set, majorCodes))),
  );
  if (!printings.length) return null;
  if (printings.length === item.printings.length) return item;
  const shown = shownPrinting(printings, item.preferred);
  return {
    ...item,
    printings,
    shown,
    card: showAs(item.catalogCard, shown),
    quantity: printings.reduce((n, p) => n + p.quantity, 0),
  };
}

/**
 * The item at a new count, as the server's set_collection_card_quantity changes it: copies added go to the copies
 * matched by name alone, copies taken away come from those first, then from the least valuable printings. A reload
 * shows exactly which printings the server took.
 */
export function withQuantity(item: CollectionViewItem, quantity: number): CollectionViewItem {
  const copies = copiesOf(item);
  let delta = quantity - item.quantity;
  const generic = copies.findIndex((c) => c.printingId === null && c.finish === "nonfoil");
  if (delta > 0) {
    if (generic >= 0) copies[generic] = { ...copies[generic]!, quantity: copies[generic]!.quantity + delta };
    else copies.push({ printingId: null, finish: "nonfoil", quantity: delta });
  } else {
    const order = [...copies.keys()].toSorted(
      (a, b) => Number(copies[b]!.printingId === null) - Number(copies[a]!.printingId === null) || b - a,
    );
    for (const index of order) {
      if (delta === 0) break;
      const take = Math.min(copies[index]!.quantity, -delta);
      copies[index] = { ...copies[index]!, quantity: copies[index]!.quantity - take };
      delta += take;
    }
  }
  return derive(
    item,
    copies.filter((c) => c.quantity > 0),
    detailsOf(item),
  );
}

/** A card added by name: its copies count as matched by name alone until the page reloads. */
export function newItem(card: CardSummary, quantity: number): CollectionViewItem {
  return viewItem(
    { card, tags: [], oracleText: "" },
    { cardId: card.id, quantity, setCodes: [], printings: [{ printingId: null, finish: "nonfoil", quantity }] },
    new Map(),
  );
}

/** The item with what the catalog knows of the card that wasn't loaded yet (a card added by name). */
export function withDetail(item: CollectionViewItem, detail: CollectionCardDetail): CollectionViewItem {
  const fresh = viewItem(
    detail,
    { cardId: item.catalogCard.id, quantity: item.quantity, setCodes: item.setCodes, printings: copiesOf(item), preferred: item.preferred },
    detailsOf(item),
  );
  return fresh;
}

const FINISH_LABEL: Record<Finish, string> = { nonfoil: "Nonfoil", foil: "Foil", etched: "Etched" };

/** Which printing a copy is, in a few words: "C21 #263 · Foil · ×2 · $4.29". */
export function printingLabel(p: OwnedPrinting, formatPrice: (usd: number) => string): string {
  const where = p.setCode ? `${p.setCode}${p.collectorNumber ? ` #${p.collectorNumber}` : ""}` : "Printing not recorded";
  return [where, FINISH_LABEL[p.finish], `×${p.quantity}`, p.price === null ? "" : formatPrice(p.price)].filter(Boolean).join(" · ");
}

/**
 * Even copies matched by name alone can have different finishes. They share the catalog art, and can be
 * previewed in the zoom, though only a known printing can be saved as a preference.
 */
export function zoomPrintings(item: CollectionViewItem): { cards: CardSummary[]; printings: OwnedPrinting[]; index: number } | null {
  const { printings } = item;
  if (printings.length < 2) return null;
  const cards = printings.map((p) => showAs(item.catalogCard, p));
  const index = item.shown ? printings.indexOf(item.shown) : 0;
  return { cards, printings, index };
}
