import type { CardSummary, ResolvedLine } from "@mtg/core/contract";

/** Double-faced cards show their front face name: "Sea Gate Restoration // Sea Gate, Reborn" → "Sea Gate Restoration". */
export function displayName(card: Pick<CardSummary, "name">): string {
  return card.name.split(" // ")[0] ?? card.name;
}

export function findResolvedCard(lines: ResolvedLine[], cardId: number): CardSummary | null {
  for (const { resolution } of lines) {
    if (resolution.status === "resolved" && resolution.card.id === cardId) return resolution.card;
  }
  return null;
}

/** How a pair's short names join: "Sam & Frodo". */
const PAIR_JOIN = " & ";
/** The longest short name the build seal names; longer, it wraps on a phone, so the seal keeps its generic words. */
const BUILD_LINK_NAME_MAX_CHARS = 20;
/** The build seal's words when the name won't fit. */
const BUILD_LINK_FALLBACK = "Build this Commander";

/**
 * A commander's name up to its first comma, a pair's joined: "Atraxa, Praetors' Voice" → "Atraxa";
 * "Sam, Loyal Attendant" with "Frodo, Adventurous Hobbit" → "Sam & Frodo". A name with no comma stays whole.
 */
export function commanderShortName(commanders: readonly Pick<CardSummary, "name">[]): string {
  return commanders.map((card) => (displayName(card).split(",")[0] ?? card.name).trim()).join(PAIR_JOIN);
}

/**
 * The words of a link that builds a commander a deck, naming it for search engines and screen readers: "Build an Atraxa
 * deck", "Build a Sam & Frodo deck", "Build an Ur-Dragon deck" (a leading "The" dropped). "Build this Commander" when
 * the short name is too long for one phone line. The article goes by the first letter, which is close enough.
 */
export function buildCommanderLinkText(commanders: readonly Pick<CardSummary, "name">[]): string {
  const short = commanderShortName(commanders).replace(/^The /, "");
  if (short === "" || short.length > BUILD_LINK_NAME_MAX_CHARS) return BUILD_LINK_FALLBACK;
  return `Build ${/^[aeiou]/i.test(short) ? "an" : "a"} ${short} deck`;
}

const WUBRG = "WUBRG";

/** The color identity a commander, or both of a pair, plays: their union, in WUBRG order. */
export function commandersIdentity(commanders: readonly Pick<CardSummary, "colorIdentity">[]): string {
  return [...WUBRG].filter((color) => commanders.some((c) => c.colorIdentity.includes(color))).join("");
}
