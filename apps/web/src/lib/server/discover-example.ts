import type { CollectionCopies } from "@mtg/core/collection";
import type { BuildResult, CardCategory, CardId, CardSummary, CommanderMatch } from "@mtg/core/contract";
import { tallyCache, targetsAtBracket, toTallyCard } from "@mtg/core/journey";
import { EXAMPLE_MATCHES_SHOWN, EXAMPLE_SETS, exampleContext, exampleShortLines, type ExampleShortLine } from "../discover-example";
import { analyzeDeckById } from "./deck";
import { getDiscover } from "./discover";
import { loadTopdeckCounted } from "./corpus";
import { getBuild } from "./recs";
import type { PublicClient } from "./supabase";

/** Rows per read of the example's printings: the API returns no more at once. */
const PRINTINGS_PAGE_ROWS = 1_000;

/** What /discover/example shows: the matches for its collection, and the deck built for the best of them. */
export interface DiscoverExample {
  /** The best match, which `build` is for. */
  commanders: CardSummary[];
  /** Its decks, which the numbers come from. */
  deckCount: number;
  build: ExampleBuild;
  short: ExampleShortLine[];
  /** The matches after it. */
  others: CommanderMatch[];
  /** TopDeck.gg's decks count in the numbers, so it is credited. */
  topdeck: boolean;
}

/** The parts of a `BuildResult` the page shows. */
export interface ExampleBuild {
  groups: { category: CardCategory; cards: CardSummary[] }[];
  basics: { card: CardSummary; quantity: number }[];
  slots: number;
  filled: number;
  /** Slots filled with cards from outside the collection, and slots left open. */
  filledByValue: number;
  open: number;
  estimatedBracket: number;
  /** The bracket a build from every card reaches, when this one falls short of the one asked for. */
  unrestrictedBracket: number | null;
}

/** One copy of every card printed in the example's sets. */
async function exampleCardIds(db: PublicClient): Promise<CardId[]> {
  const codes = EXAMPLE_SETS.map((set) => set.code);
  const ids = new Set<number>();
  for (let from = 0; ; from += PRINTINGS_PAGE_ROWS) {
    const { data, error } = await db
      .from("printings")
      .select("card_id")
      .in("set_code", codes)
      .is("deleted_at", null)
      .order("id")
      .range(from, from + PRINTINGS_PAGE_ROWS - 1);
    if (error) throw new Error(`Loading the example's cards failed: ${error.message}`);
    for (const row of data) ids.add(row.card_id);
    if (data.length < PRINTINGS_PAGE_ROWS) return [...ids] as CardId[];
  }
}

/** The lines the built deck is short on, read the way the Build page reads them: its list through the deck analysis. */
async function shortLines(db: PublicClient, build: BuildResult): Promise<ExampleShortLine[]> {
  const commanders = build.commanderKey.commanders;
  const spells = build.groups.flatMap((group) => group.cards.map((c) => ({ card: c.card, quantity: 1 })));
  const main = [...spells, ...build.basics.map((b) => ({ card: b.card, quantity: b.quantity }))];
  const analysis = await analyzeDeckById(db, {
    commanders: commanders.map((c) => c.id),
    cards: main.map((e) => ({ cardId: e.card.id, quantity: e.quantity, section: "main" })),
  });
  const { bracket } = exampleContext([], []);
  if (!analysis.statTargets) return exampleShortLines(build.feasibility.collectionGaps, [], null);
  const targets = targetsAtBracket(analysis.statTargets, bracket, false);
  const tallied = (card: (typeof commanders)[number]) => toTallyCard(card, card.roles ?? analysis.cardRoles[card.id] ?? []);
  const report = tallyCache().report(
    analysis,
    main.map((e) => ({ card: tallied(e.card), quantity: e.quantity })),
    commanders.map(tallied),
    targets,
    { chosen: bracket, competitive: false, signals: analysis.bracketSignals, combos: analysis.combos, overBracketAdds: new Map() },
  );
  return exampleShortLines(build.feasibility.collectionGaps, report.stats, targets);
}

/** The build's commanders: the best match's, or a throw when the cards suit none. */
function bestMatch(matches: readonly CommanderMatch[]): CommanderMatch {
  const [best] = matches;
  if (!best) throw new Error("The example collection matched no commander.");
  return best;
}

/**
 * The real ranking and the real build over the example's cards. Only `scripts/build-discover-example.ts` runs it, to
 * write the file the page shows (`discover-example.json`).
 */
export async function loadDiscoverExample(db: PublicClient): Promise<DiscoverExample> {
  const ids = await exampleCardIds(db);
  if (ids.length === 0) throw new Error("The example's sets hold no cards in this catalog.");
  const collection: CollectionCopies = { owned: new Map(ids.map((id) => [id, 1])), builtDecks: [] };
  const [found, topdeck] = await Promise.all([getDiscover(db, collection, { built: async () => new Set() }), loadTopdeckCounted(db)]);
  const best = bestMatch(found.matches);
  const context = exampleContext(
    best.commanders.map((c) => c.id),
    ids,
  );
  const build = await getBuild(db, { context, collection, fill: "none" });
  const { slots, filled, filledByValue, open } = build.feasibility;
  return {
    commanders: best.commanders.map(unpriced),
    deckCount: best.deckCount,
    build: {
      groups: build.groups.map((group) => ({ category: group.category, cards: group.cards.map((c) => unpriced(c.card)) })),
      basics: build.basics.map((basic) => ({ card: unpriced(basic.card), quantity: basic.quantity })),
      slots,
      filled,
      filledByValue,
      open,
      estimatedBracket: build.estimatedBracket,
      unrestrictedBracket: build.shortfall?.unrestricted ?? null,
    },
    short: await shortLines(db, build),
    // The first match is the one built.
    others: found.matches.slice(1, EXAMPLE_MATCHES_SHOWN).map((match) => ({
      ...match,
      commanders: match.commanders.map(unpriced),
      signature: match.signature.map((played) => ({ ...played, card: unpriced(played.card) })),
    })),
    topdeck,
  };
}

/** Without its price: only the cards outside the example show one, and a price left in the file would go stale unseen. */
const unpriced = (card: CardSummary): CardSummary => ({ ...card, price: null });
