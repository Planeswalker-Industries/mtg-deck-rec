import type { CardId, CollectionArt, PrintingChoice, PrintingId } from "@mtg/core/contract";

/**
 * How a collection kept in this browser is shown: the printing chosen for each card in the card zoom, and the header
 * art. An account keeps both on the server (collection_printing_choices, collection_settings); these are the browser's
 * own, small enough for localStorage.
 */
const CHOICES_KEY = "spellchasm:collection-printings";
const ART_KEY = "spellchasm:collection-art";

const FINISHES = new Set(["nonfoil", "foil", "etched"]);

function read(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    // Storage can be off (private browsing) or hold something else: the defaults show instead.
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage refused: the choice lasts until the page reloads.
  }
}

/** The printing chosen for each card, keyed by card id. */
export function browserPrintingChoices(): Map<number, PrintingChoice> {
  const raw = read(CHOICES_KEY);
  const choices = new Map<number, PrintingChoice>();
  if (typeof raw !== "object" || raw === null) return choices;
  for (const [cardId, value] of Object.entries(raw)) {
    const v = value as { printingId?: unknown; finish?: unknown };
    if (typeof v.printingId === "string" && typeof v.finish === "string" && FINISHES.has(v.finish)) {
      choices.set(Number(cardId), { printingId: v.printingId as PrintingId, finish: v.finish as PrintingChoice["finish"] });
    }
  }
  return choices;
}

/** Records (or with null clears) the printing chosen for a card. */
export function setBrowserPrintingChoice(cardId: CardId, choice: PrintingChoice | null): void {
  const choices = Object.fromEntries(browserPrintingChoices());
  if (choice === null) delete choices[cardId];
  else choices[cardId] = choice;
  write(CHOICES_KEY, Object.keys(choices).length === 0 ? null : choices);
}

/** The header art chosen for this browser's collection, or null for the default. */
export function browserCollectionArt(): CollectionArt | null {
  const v = read(ART_KEY) as { cardId?: unknown; printingId?: unknown } | null;
  if (!v || typeof v.cardId !== "number") return null;
  return { cardId: v.cardId as CardId, printingId: typeof v.printingId === "string" ? (v.printingId as PrintingId) : null };
}

export function setBrowserCollectionArt(art: CollectionArt | null): void {
  write(ART_KEY, art);
}
