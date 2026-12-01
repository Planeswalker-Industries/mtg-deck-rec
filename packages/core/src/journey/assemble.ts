// packages/core/src/journey/assemble.ts
import type { CardId } from '../contract';

/** One line of the Assemble checklist: a card and how many copies the deck holds. One tap finds every copy. */
export interface ChecklistLine {
  id: CardId;
  quantity: number;
}

/**
 * The found ids stored for a deck: a JSON array of card ids. Anything that isn't one (a damaged value, another
 * version's format) reads as nothing found; ids no longer in the deck and repeats are dropped, in stored order.
 */
export function parseFoundIds(raw: string | null, deckIds: ReadonlySet<CardId>): CardId[] {
  if (!raw) return [];
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(stored)) return [];
  const found = new Set<CardId>();
  for (const value of stored) {
    if (typeof value === 'number' && deckIds.has(value as CardId)) found.add(value as CardId);
  }
  return [...found];
}

/** The stored form of a deck's found ids. */
export function serializeFoundIds(found: readonly CardId[]): string {
  return JSON.stringify(found);
}

/** Found becomes not found and the other way round. */
export function toggleFoundId(found: readonly CardId[], id: CardId): CardId[] {
  return found.includes(id) ? found.filter((f) => f !== id) : [...found, id];
}

/** Copies found and copies in the deck: a line of four counts four. */
export function checklistProgress(lines: readonly ChecklistLine[], found: ReadonlySet<CardId>): { found: number; total: number } {
  let foundCopies = 0;
  let total = 0;
  for (const line of lines) {
    total += line.quantity;
    if (found.has(line.id)) foundCopies += line.quantity;
  }
  return { found: foundCopies, total };
}
