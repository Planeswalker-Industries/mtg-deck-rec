import type { BuildResult, RecContext } from "@mtg/core/contract";
import { buildEntries } from "./use-deck-build";

/**
 * What the upgrades are asked for: the build's own request (commanders, bracket, competitive, Game Changers, collection)
 * with the deck as built, owned-only so every unowned card is one to buy, as Finish asks. The lines the build opened to
 * buying are left out, so their unowned cards count as ones to buy too. The budget is the one picked here, each card
 * held to it as well (`totalCapUsd` holds them together); the build's max per card stays when it is above $0, which
 * meant "owned cards only".
 */
export function upgradeContext(context: RecContext, result: BuildResult, totalCapUsd: number | undefined): RecContext {
  const { budget, buyFor: _buyFor, ...rest } = context;
  const cardCapUsd = budget?.cardCapUsd || undefined;
  const upgradeBudget = {
    ...(cardCapUsd === undefined ? {} : { cardCapUsd }),
    ...(totalCapUsd === undefined ? {} : { spendLeftUsd: totalCapUsd }),
  };
  return {
    ...rest,
    deck: { commanders: context.deck.commanders, cards: buildEntries(result) },
    ownershipMode: "only",
    ...(Object.keys(upgradeBudget).length > 0 ? { budget: upgradeBudget } : {}),
  };
}
