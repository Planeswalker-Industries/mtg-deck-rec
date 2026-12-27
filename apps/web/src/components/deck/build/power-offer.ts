import type { BuildCard, BuildResult, CardId, CardSummary, DeckBudget, ErrorCode, RecContext } from "@mtg/core/contract";
import { MAX_LIFT_CARDS } from "@mtg/core/commander";
import { MAX_BUDGET_USD } from "@mtg/core/schemas";
import { getApis } from "@/lib/api/client";
import { reportClientError } from "@/lib/client-error-report";

export interface PowerOffer {
  before: BuildResult;
  improved: BuildResult;
  cards: CardSummary[];
  usd: number;
  approvedBudget: DeckBudget | null;
}

/** Failed offer checks that open no ticket from the browser: refusals, not failures. */
const QUIET_CODES = new Set<ErrorCode>(["RATE_LIMITED", "VALIDATION"]);

const cents = (card: CardSummary) => Math.round((card.price?.usd ?? 0) * 100);

/**
 * The deck Fix Now proposes: the build as it stands with its weakest spells swapped for the lift cards (owner,
 * 2026-12-15). Rebuilding around the lifts instead cut whatever Build would have picked last, Gwen's best cards among
 * them. A card the player kept is never cut, nor one every deck runs, nor one that alone fills a role the deck was short on. Null when there
 * aren't enough spells to swap.
 */
export function swapIn(before: BuildResult, lifts: readonly CardId[], everyDeck: readonly CardId[] = []): CardId[] | null {
  const cards = before.groups.flatMap((g) => g.cards);
  const roleHolders = new Map<string, number>();
  for (const c of cards) for (const role of c.fillsRoles) roleHolders.set(role.id, (roleHolders.get(role.id) ?? 0) + 1);
  const soleRole = (c: BuildCard) => c.fillsRoles.some((role) => roleHolders.get(role.id) === 1);
  const cut = cards
    .filter(
      (c) => c.category !== "land" && c.origin !== "kept" && !lifts.includes(c.card.id) && !everyDeck.includes(c.card.id) && !soleRole(c),
    )
    .sort((a, b) => a.score.total - b.score.total || a.card.id - b.card.id)
    .slice(0, lifts.length);
  if (cut.length < lifts.length) return null;
  const out = new Set(cut.map((c) => c.card.id));
  return [...cards.map((c) => c.card.id).filter((id) => !out.has(id)), ...lifts];
}

/**
 * Ask Build for the swapped deck, every card reserved, so it only lays the lands again and reads the bracket of
 * exactly that deck. The lift cards are a one-list exception. They must count toward the cart and round spend,
 * unlike the cards the player actually kept from a pasted list. `priceOf` prices the build's cards at the store the
 * context names, which may not be the one it was built at.
 */
export async function preparePowerOffer(
  before: BuildResult,
  context: RecContext,
  analysisIds: CardId[],
  everyDeck: readonly CardId[] = [],
  priceOf: (card: CardSummary) => CardSummary = (card) => card,
): Promise<PowerOffer | null> {
  const { liftIds, competitiveShare } = before.bracketSignals;
  // Both lists are sized to a bracket's window, so they are never added together: that pushed the share past the
  // window (Gwen at 3, 2026-12-15). The analysis's list, which reaches outside the spending cap, stands in when the
  // build found none. Only the requested bracket's complete rebuild can establish whether the cards work together.
  const ids = (liftIds.length ? liftIds : analysisIds).slice(0, MAX_LIFT_CARDS);
  if (!ids.length || competitiveShare === null) return null;
  // Reserved cards cost the rebuild nothing, so what the build already spent on them comes off the money it may still
  // spend (on lands): otherwise it spends the budget twice.
  const spentCents = before.groups
    .flatMap((g) => g.cards)
    .filter((c) => !context.ownership || !c.owned)
    .reduce((sum, c) => sum + cents(priceOf(c.card)), 0);
  const spendLeft = context.budget?.spendLeftUsd;
  const budget =
    context.budget && spendLeft !== undefined
      ? { ...context.budget, spendLeftUsd: Math.max(0, Math.round(spendLeft * 100) - spentCents) / 100 }
      : context.budget;
  const rebuild = async (lifts: readonly CardId[]) => {
    const deck = swapIn(before, lifts, everyDeck);
    if (!deck) return null;
    const reserved = deck.map((cardId) => ({ cardId, section: "main" as const, quantity: 1 }));
    const response = await getApis().recs.build({
      context: { ...context, deck: { ...context.deck, cards: reserved }, ...(budget ? { budget } : {}) },
      fill: "none",
    });
    if (!response.ok) {
      // A refusal that isn't a bug (a rate limit, a bad request) is the server's to log; anything else may be the
      // browser's alone (a dropped connection), so it opens a ticket here. The player sees Dismiss in Fix Now's place.
      if (!QUIET_CODES.has(response.error.code))
        reportClientError("build.powerOffer", response.error.message, { code: response.error.code, context: { liftCards: lifts.length } });
      return null;
    }
    return response.data;
  };
  let lifts = ids;
  let next = await rebuild(lifts);
  // The list's size is a projection; when the rebuild still lands over the bracket, one more try with the stronger half.
  if (next && next.estimatedBracket > context.bracket && lifts.length > 1) {
    lifts = lifts.slice(0, Math.ceil(lifts.length / 2));
    next = await rebuild(lifts);
  }
  // Fix Now offers only a rebuild that reaches the bracket asked (owner, 2026-12-15): one still under it swapped Gwen's
  // best cards for owned staples and stayed at bracket 2. The alert then asks for a larger budget instead.
  if (
    !next ||
    next.estimatedBracket !== context.bracket ||
    (next.bracketSignals.competitiveShare ?? 0) <= competitiveShare ||
    next.feasibility.open > before.feasibility.open
  )
    return null;

  const old = new Set(before.groups.flatMap((g) => g.cards.map((c) => c.card.id)));
  // Every card came back reserved (kept): the ones the build already held keep the origin they had there.
  const was = new Map(before.groups.flatMap((g) => g.cards.map((c) => [c.card.id, c.origin] as const)));
  const added: CardSummary[] = [];
  const paid: CardSummary[] = [];
  const fills: CardSummary[] = [];
  const groups = next.groups.map((group) => ({
    ...group,
    cards: group.cards.map((pick) => {
      const { card } = pick;
      const missing = !context.ownership || !pick.owned;
      const reservedHere = pick.origin === "kept" && lifts.includes(card.id);
      const origin = reservedHere ? (context.ownership && missing ? "fill" : "pick") : (was.get(card.id) ?? pick.origin);
      if (origin === "fill") fills.push(card);
      if (!old.has(card.id)) {
        if (missing) paid.push(card);
        if (reservedHere) added.push(card);
      }
      return { ...pick, origin };
    }),
  }));
  if (!added.length || paid.some((card) => !card.price)) return null;
  const quote = paid.length ? paid : added;
  const usd = paid.reduce((sum, card) => sum + cents(card), 0) / 100;
  const { spendLeftUsd, cardCapUsd } = context.budget ?? {};
  // The commanders come out of the same money (Build takes them off too); with a collection it is the build's to tell.
  const commanderCents = context.ownership ? 0 : before.commanderKey.commanders.reduce((sum, card) => sum + cents(priceOf(card)), 0);
  const total = (commanderCents + groups.flatMap((g) => g.cards).reduce((sum, c) => sum + (c.owned ? 0 : cents(c.card)), 0)) / 100;
  const overBudget =
    (spendLeftUsd !== undefined && total > spendLeftUsd) ||
    (cardCapUsd !== undefined && paid.some((card) => cents(card) > Math.round(cardCapUsd * 100)));
  // An exception never opens up extra spending for later picks. Only raise the per-card
  // limit when this list already consumes the entire approved total.
  if (overBudget && total > MAX_BUDGET_USD) return null;
  const approvedBudget: DeckBudget | null = overBudget
    ? {
        ...(spendLeftUsd !== undefined ? { spendUsd: Math.max(spendLeftUsd, total) } : {}),
        ...(cardCapUsd !== undefined
          ? {
              cardCapUsd:
                spendLeftUsd !== undefined && total >= spendLeftUsd
                  ? Math.max(cardCapUsd, ...paid.map((card) => cents(card) / 100))
                  : cardCapUsd,
            }
          : {}),
      }
    : null;
  const { feasibility } = next;
  const asOf =
    fills
      .map((c) => c.price?.asOf)
      .sort()
      .filter((date) => date !== undefined)
      .at(-1) ?? null;
  const improved: BuildResult = {
    ...next,
    groups,
    feasibility: {
      ...feasibility,
      filled: feasibility.slots - feasibility.open - fills.length,
      filledByValue: fills.length,
    },
    ...(context.ownership ? { fillCost: { cards: fills.length, usd: fills.reduce((sum, c) => sum + cents(c), 0) / 100, asOf } } : {}),
  };
  return { before, improved, cards: quote, usd, approvedBudget };
}
