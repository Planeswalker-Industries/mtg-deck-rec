import type { FixBlock } from "@mtg/core/journey";

/**
 * Why a line has no card to trade, in the words Review and Finish both show. `bought`: the player opened the line to
 * buying; `collectionOnly`: suggestions otherwise keep to the collection's cards.
 */
export function blockedWords(reason: FixBlock, { collectionOnly, bought }: { collectionOnly: boolean; bought: boolean }): string {
  if (reason === "skipped") return "Skipped";
  if (reason === "noCardOut") return "No safe card to take out";
  if (collectionOnly && !bought) return "Not in your collection";
  return bought ? "No card to buy for it" : "No card to bring in";
}
