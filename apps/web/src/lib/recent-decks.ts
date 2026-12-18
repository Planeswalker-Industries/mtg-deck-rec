/**
 * The saved decks this browser opened most recently, newest first: only their codes and when, so nothing about a deck
 * goes stale here. The collection page's Recent decks drawer matches the codes against the player's own decks, read
 * fresh on the server, so a renamed deck shows its new name and a deleted or someone else's deck never shows.
 */

const STORAGE_KEY = "mtg-deck-rec:recent-decks";
/** Kept beyond the drawer's two, so a few decks deleted since still leave two to show. */
const RECENT_DECKS_KEPT = 10;

interface RecentDeck {
  code: string;
  openedAt: number;
}

const isRecentDeck = (value: unknown): value is RecentDeck => {
  const v = value as Partial<RecentDeck> | null;
  return typeof v?.code === "string" && typeof v.openedAt === "number";
};

function readAll(): RecentDeck[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isRecentDeck) : [];
  } catch {
    // Storage is blocked or holds something else: nothing remembered.
    return [];
  }
}

/** Codes of the decks opened in this browser, newest first. */
export function readRecentDeckCodes(): string[] {
  return readAll()
    .sort((a, b) => b.openedAt - a.openedAt)
    .map((d) => d.code);
}

/** Puts this deck at the head of the list. */
export function rememberDeckOpen(code: string): void {
  const rest = readAll().filter((d) => d.code !== code);
  const next = [{ code, openedAt: Date.now() }, ...rest].slice(0, RECENT_DECKS_KEPT);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage is blocked; the drawer falls back to the decks updated last.
  }
}

/**
 * The decks to show, newest opened first; when fewer than `count` were opened here, the rest are the decks updated
 * last (the order they come in), so a player with decks never finds the drawer empty.
 */
export function pickRecentDecks<T extends { code: string }>(decks: readonly T[], openedCodes: readonly string[], count: number): T[] {
  const byCode = new Map(decks.map((d) => [d.code, d]));
  const picked: T[] = [];
  for (const code of openedCodes) {
    const deck = byCode.get(code);
    if (deck) picked.push(deck);
  }
  for (const deck of decks) if (!picked.includes(deck)) picked.push(deck);
  return picked.slice(0, count);
}
