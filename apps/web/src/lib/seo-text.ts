import type { CommanderLegality } from "@mtg/core/contract";
import { SITE_NAME } from "@/lib/constants";

/*
 * Search-result titles and descriptions. Each page leads with its own name, then the words people search with
 * ("Commander", "EDH", "MTG"), then what only this site offers. Optional parts drop out when a long name leaves no
 * room, so a page never runs past what Google shows.
 */

/** Google cuts a result's title at about 600 px, roughly 60 characters. */
const TITLE_MAX_CHARS = 60;
/** Google cuts a result's snippet at about 160 characters. */
const DESCRIPTION_MAX_CHARS = 160;
/** The root layout's title template adds this; a page that builds its own title adds it only where it fits. */
const BRAND_SUFFIX = ` | ${SITE_NAME}`;

/** The home page's title: the brand, then what it is in the words people search with. */
export const HOME_TITLE = `${SITE_NAME}: MTG Commander Deck Builder & Upgrade Tool`;

/** The home page's description, and the site's default for a page without one of its own. */
export const SITE_DESCRIPTION =
  "Build Commander (EDH) decks from your Magic: The Gathering collection: find the commanders your cards suit, or build and upgrade any deck.";

/**
 * `name` and the richest of `tails` (richest first) that keeps the title within budget, with the brand after it when
 * that still fits. Google shows the site's name on its own line, so the brand is the first thing to go. A name too
 * long for every tail keeps the last (shortest) one: the name comes first, so a cut takes only the end.
 */
export function fitTitle(name: string, tails: readonly string[]): string {
  const title = `${name}${tails.find((tail) => name.length + tail.length <= TITLE_MAX_CHARS) ?? tails.at(-1) ?? ""}`;
  return title.length + BRAND_SUFFIX.length <= TITLE_MAX_CHARS ? `${title}${BRAND_SUFFIX}` : title;
}

/**
 * Sentences joined within the description budget. Each slot lists its wordings, richest first; the first slot is
 * always kept (its shortest wording when none fits), and each later slot adds its richest wording that still fits, or
 * nothing.
 */
export function fitDescription(slots: readonly (readonly string[])[]): string {
  const [first = [], ...rest] = slots;
  let text = first.find((s) => s.length <= DESCRIPTION_MAX_CHARS) ?? first.at(-1) ?? "";
  for (const slot of rest) {
    const next = slot.find((s) => text.length + 1 + s.length <= DESCRIPTION_MAX_CHARS);
    if (next) text = `${text} ${next}`;
  }
  return text;
}

/** "Atraxa, Praetors' Voice Commander (EDH): Top Cards & Upgrades". */
export function commanderTitle(names: string): string {
  return fitTitle(names, [
    " Commander (EDH) Deck: Top Cards & Upgrades",
    " Commander (EDH): Top Cards & Upgrades",
    " Commander (EDH) Deck",
    " EDH Deck",
  ]);
}

/** "Sol Ring: Commander (EDH) Stats & Similar Cards": similar cards are what this page has that a card search doesn't. */
export function cardTitle(name: string): string {
  return fitTitle(name, [": Commander (EDH) Stats & Similar Cards", ": EDH Stats & Similar Cards", " in Commander (EDH)", " (EDH)"]);
}

/** "10 ramp, 12 card advantage and 8 removal". */
function roleCounts(roles: readonly { label: string; avgPerDeck: number }[]): string {
  const parts = roles.map((r) => `${Math.round(r.avgPerDeck)} ${r.label.toLowerCase()}`);
  const last = parts.pop();
  return parts.length > 0 ? `${parts.join(", ")} and ${last}` : (last ?? "");
}

/**
 * A commander page's description: its most played cards, the average deck's role counts (fewer roles when the name is
 * long), then building one. `deckCount` is null below the indexing bar, where a small count undersells the page.
 */
export function commanderDescription(o: {
  names: string;
  roles: readonly { label: string; avgPerDeck: number }[];
  deckCount: number | null;
}): string {
  // Each shorter wording leaves out the last role.
  const roleWordings = o.roles.map((_, i) => `Average deck: ${roleCounts(o.roles.slice(0, o.roles.length - i))}.`);
  return fitDescription([
    [`${o.names} Commander (EDH) decks: the most played cards by type, with prices.`],
    roleWordings,
    ["Build one by bracket, budget or your collection.", "Build one by bracket or budget."],
    o.deckCount === null ? [] : [`From ${o.deckCount.toLocaleString("en-US")} decks.`],
  ]);
}

/** How a card that can't be played reads: "banned in Commander (EDH)". */
const NOT_PLAYABLE: Record<Exclude<CommanderLegality, "legal">, string> = {
  banned: "banned",
  restricted: "restricted",
  not_legal: "not legal",
};

/**
 * A card page's description: cards that do the same job, whether it is a Game Changer, then the commander whose decks
 * run it most often. No percentage: in a snippet a share reads as ambiguous (of every deck, or of the card's own), so
 * the page's tiles carry the numbers (owner, 2026-12-19). A name too long for the budget leaves the plain wording.
 */
export function cardDescription(o: {
  name: string;
  legality: CommanderLegality;
  gameChanger: boolean;
  topCommander: { names: string } | null;
}): string {
  const top = o.legality === "legal" ? o.topCommander : null;
  return fitDescription([
    [
      o.legality === "legal"
        ? `${o.name} in Commander (EDH): cards that do the same job, with prices.`
        : `${o.name} is ${NOT_PLAYABLE[o.legality]} in Commander (EDH). Cards that do the same job, with prices.`,
    ],
    o.gameChanger ? ["On the Game Changers list."] : [],
    top ? [`Most played with ${top.names}.`, "The commanders that play it most."] : [],
  ]);
}

/** The build start, and the built deck's page, whose address says nothing of its own to a visitor. */
export const BUILD_TITLE = "Commander (EDH) Deck Builder for Any Commander";
export const BUILD_DESCRIPTION =
  "Build an MTG Commander deck around any commander, at your bracket and budget. Picks follow what real EDH decks play, and can come from cards you own.";

/** The paste form, and the round's page, the same way. */
export const UPGRADE_TITLE = "Commander Deck Upgrade Tool: Add, Cut & Swap";
export const UPGRADE_DESCRIPTION =
  "Paste a Magic: The Gathering Commander decklist for cards to add, cut and swap, ranked by what real EDH decks play. Use cards you own, find lower-cost swaps.";
