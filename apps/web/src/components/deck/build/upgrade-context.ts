import type { BuildResult, RecContext } from "@mtg/core/contract";
import { buildEntries } from "./use-deck-build";

/**
 * What the upgrades' adds and cuts are asked for: the build's own request (commanders, bracket, competitive, collection)
 * with the deck as built, owned cards first so that unowned ones are suggested too. The lines the build opened to buying
 * are left out. The only budget is a cap per card: no higher than the total picked here, and no higher than the build's
 * max per card when that is above $0, which meant "owned cards only".
 */
export function upgradeContext(context: RecContext, result: BuildResult, totalCapUsd: number | undefined): RecContext {
  const rest: RecContext = { ...context };
  delete rest.budget;
  delete rest.buyFor;
  const { budget } = context;
  const caps = [budget?.cardCapUsd || undefined, totalCapUsd].filter((cap): cap is number => cap !== undefined);
  return {
    ...rest,
    deck: { commanders: context.deck.commanders, cards: buildEntries(result) },
    ownershipMode: "first",
    ...(caps.length > 0 ? { budget: { cardCapUsd: Math.min(...caps) } } : {}),
  };
}
