import type { DeckInput, RecContext } from "@mtg/core/contract";

/**
 * What the upgrades' adds and cuts are asked for: the round's own settings (bracket, competitive, collection) on `deck`,
 * owned cards first so that unowned ones are suggested too. The lines opened to buying are left out. The only budget is
 * a cap per card: no higher than the total picked here, and no higher than the player's max per card when that is above
 * $0, which meant "owned cards only".
 */
export function upgradeContext(context: RecContext, deck: DeckInput, totalCapUsd: number | undefined): RecContext {
  const rest: RecContext = { ...context };
  delete rest.budget;
  delete rest.buyFor;
  const caps = [context.budget?.cardCapUsd || undefined, totalCapUsd].filter((cap): cap is number => cap !== undefined);
  return {
    ...rest,
    deck,
    ownershipMode: "first",
    ...(caps.length > 0 ? { budget: { cardCapUsd: Math.min(...caps) } } : {}),
  };
}
