import type { DeckInput, RecContext } from "@mtg/core/contract";

/**
 * What the upgrades' cuts and swaps are asked for: the round's own settings (bracket, competitive, collection) on `deck`,
 * owned cards first so that unowned ones are suggested too. The lines opened to buying are left out. The only budget is
 * the player's max per card when that is above $0, which meant "owned cards only": the total picked in Upgrades is kept
 * to on screen, so another one asks for nothing.
 */
export function upgradeContext(context: RecContext, deck: DeckInput): RecContext {
  const rest: RecContext = { ...context };
  delete rest.budget;
  delete rest.buyFor;
  const cardCapUsd = context.budget?.cardCapUsd;
  return {
    ...rest,
    deck,
    ownershipMode: "first",
    ...(cardCapUsd ? { budget: { cardCapUsd } } : {}),
  };
}
