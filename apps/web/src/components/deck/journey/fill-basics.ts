import { identityToMask } from "@mtg/core/commander";
import type { CardSummary } from "@mtg/core/contract";
import { BASIC_LAND_NAMES, isFrontLand, manaSymbols, splitBasics } from "@mtg/core/scoring";
import { getApis } from "@/lib/api/client";

/**
 * The basic lands that fill `count` holes in a deck, split as a build splits them: each colour of the commanders'
 * identity gets its share of the coloured mana symbols on the commanders and the deck's spells (Wastes when colourless).
 * As a decklist, so the names resolve to cards the way a pasted list does.
 */
function basicsToFill(count: number, commanders: readonly CardSummary[], deck: readonly CardSummary[]): string {
  const mask = identityToMask(commanders.flatMap((c) => [...c.colorIdentity]));
  const symbols = new Map<string, number>();
  for (const card of [...commanders, ...deck]) {
    if (isFrontLand(card.typeLine)) continue;
    for (const [colour, n] of manaSymbols(card.manaCost)) symbols.set(colour, (symbols.get(colour) ?? 0) + n);
  }
  return [...splitBasics(count, mask, symbols)].map(([colour, quantity]) => `${quantity} ${BASIC_LAND_NAMES[colour]}`).join("\n");
}

/** The same as cards, one for each copy, or why there are none. */
export async function findBasics(
  ...asked: Parameters<typeof basicsToFill>
): Promise<{ ok: true; cards: CardSummary[] } | { ok: false; message: string }> {
  const r = await getApis().actions.parseDeck({ text: basicsToFill(...asked) });
  if (!r.ok) return { ok: false, message: r.error.message };
  const cards = r.data.lines.flatMap(({ line, resolution }) =>
    resolution.status === "resolved" ? Array.from({ length: line.quantity }, () => resolution.card) : [],
  );
  return cards.length > 0 ? { ok: true, cards } : { ok: false, message: "Couldn't find the basic lands. Try again." };
}
