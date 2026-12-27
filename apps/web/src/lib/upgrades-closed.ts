import { UPGRADES_CLOSED_KEY } from "@/lib/deck-storage-keys";

/** Built decks remembered as closed: more than a player goes back to. */
const CLOSED_DECKS_KEPT = 20;

function closedDecks(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(UPGRADES_CLOSED_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

/** Whether the player closed Upgrades on this built deck (by `deckKey`), so it stays closed there. */
export const upgradesClosed = (deck: string): boolean => closedDecks().includes(deck);

export function keepUpgradesClosed(deck: string, closed: boolean): void {
  const others = closedDecks().filter((key) => key !== deck);
  try {
    localStorage.setItem(UPGRADES_CLOSED_KEY, JSON.stringify((closed ? [deck, ...others] : others).slice(0, CLOSED_DECKS_KEPT)));
  } catch {
    // Storage is blocked or full: Upgrades opens again next time.
  }
}
