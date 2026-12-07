import type { CardId, ResolvedLine } from '../../contract';
import { isValidPartnerPair, type PartnerFacts } from './validate';

/**
 * A pasted list that names no commander has its first card taken as the commander (`parseDecklist`'s
 * `commanderGuessed`). A partner deck exported that way leads with both commanders, as Moxfield's text export does.
 * When the guessed commander can share the command zone and the very next line is one copy of a card it pairs with
 * legally (Partner, Partner with, Partner—group, a Background, a Doctor), that card becomes the second commander.
 * A commander the list named stays alone. Returns the same array when nothing pairs.
 */
export function pairGuessedPartner(
  lines: ResolvedLine[],
  commanderGuessed: boolean,
  factsOf: (id: CardId) => PartnerFacts | undefined,
): ResolvedLine[] {
  if (!commanderGuessed) return lines;
  const commanderAt = lines.findIndex((l) => l.line.section === 'commander');
  if (commanderAt < 0 || lines.some((l, i) => i !== commanderAt && l.line.section === 'commander')) return lines;
  const first = lines[commanderAt];
  const next = lines[commanderAt + 1];
  if (!first || !next || next.line.section !== 'main' || next.line.quantity !== 1) return lines;
  if (first.resolution.status !== 'resolved' || next.resolution.status !== 'resolved') return lines;
  const a = factsOf(first.resolution.card.id);
  const b = factsOf(next.resolution.card.id);
  if (!a?.partnerKind || !b?.partnerKind || !isValidPartnerPair(a, b)) return lines;
  return lines.map((l, i) => (i === commanderAt + 1 ? { ...l, line: { ...l.line, section: 'commander' } } : l));
}
