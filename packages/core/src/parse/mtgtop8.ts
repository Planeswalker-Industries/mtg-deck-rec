import { linkedDecklist, type LinkedCard } from './linked-deck';

/** "// FORMAT : Duel Commander" */
const FORMAT = /^\/\/[ \t]*FORMAT[ \t]*:[ \t]*(\S.*)$/im;
const COMMANDER_FORMAT = /\b(?:commander|c?edh)\b/i;
/** "1 [ISD] Snapcaster Mage", "SB:  1 [] Aminatou, the Fateshifter". The set codes are Magic Online's old ones, not Scryfall's. */
const CARD = /^(SB:\s*)?(\d+)\s+\[[^\]]*\]\s*(\S.*)$/;
/** A command zone holds at most a pair. */
const MAX_COMMANDERS = 2;

/**
 * Decklist text for an MTGTop8 deck file (https://mtgtop8.com/dec?d=:id), or null when it doesn't look like one. In a
 * Commander format the sideboard line is the commander; in any other it is a sideboard, which is left out.
 */
export function mtgtop8Decklist(file: string): string | null {
  const format = FORMAT.exec(file)?.[1];
  if (!format) return null;

  const main: LinkedCard[] = [];
  const side: LinkedCard[] = [];
  for (const raw of file.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('//')) continue;
    const match = CARD.exec(line);
    if (!match?.[3]) return null;
    (match[1] ? side : main).push({ name: match[3], quantity: Number(match[2]), board: 'main' });
  }
  if (!COMMANDER_FORMAT.test(format)) return linkedDecklist(main);
  // More than a pair doesn't say which are the commanders: all of them stay in the deck and the app asks.
  const named = side.reduce((sum, card) => sum + card.quantity, 0) <= MAX_COMMANDERS;
  return linkedDecklist([...side.map((card) => (named ? { ...card, board: 'commander' as const } : card)), ...main]);
}
