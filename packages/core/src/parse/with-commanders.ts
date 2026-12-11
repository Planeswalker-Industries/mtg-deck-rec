import type { CardId, ResolvedLine } from '../contract';

/**
 * The resolved lines with `picked` as the commanders, in the order given, and every other card in the deck: a card the
 * parser promoted goes back to the main deck with its line's full quantity (T138).
 */
export function withCommanders(lines: readonly ResolvedLine[], picked: readonly CardId[]): ResolvedLine[] {
  const idOf = (l: ResolvedLine) => (l.resolution.status === 'resolved' ? l.resolution.card.id : null);
  const chosen = picked.flatMap((id) => lines.filter((l) => idOf(l) === id).slice(0, 1));
  const commanders = chosen.map((l) => ({ ...l, line: { ...l.line, section: 'commander' as const } }));
  const rest = lines
    .filter((l) => !chosen.includes(l))
    .map((l) => (l.line.section === 'commander' ? { ...l, line: { ...l.line, section: 'main' as const } } : l));
  return [...commanders, ...rest];
}
