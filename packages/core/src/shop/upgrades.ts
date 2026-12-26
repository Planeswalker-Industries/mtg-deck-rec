import type {
  AddSuggestion,
  Bracket,
  CardSummary,
  CorpusEvidence,
  CutSuggestion,
  DeckCombo,
  SwapResult,
  SwapSuggestion,
  UpgradeSuggestion,
} from '../contract';
import { PLAY_MARK_MIN_SHARE } from '../journey/compare';
import { isSweeper, REMOVAL_ROLE_ID, type TagsOf } from '../journey/coverage';
import type { StatLine } from '../journey/deck-tally';
import { comparablePlayRates } from '../journey/impact';
import { SWEEPER_TAG_IDS } from '../journey/shared-jobs';
import { cardCategory, isFrontLand } from '../scoring/add';

// Upgrades worth buying (T102): for a deck the collection fully supplies, the unowned cards that would improve it most,
// one per deck card they replace. Pure, so the route and the mock APIs pick the same way.

/**
 * Specific jobs two cards must share before one is an upgrade of the other. One in common is chance (both gain life, both
 * fly); over the owner's builds two kept the likes of Feed the Swarm for Swords to Plowshares (2026-12-26).
 */
const SAME_JOB_MIN_TAGS = 2;
/** The most an upgrade's mana value may differ from the card it replaces, so it fills the same place on the curve. */
const SAME_JOB_MANA_VALUE_RANGE = 1;

/** How many upgrades Finish shows: one short list. */
export const DEFAULT_UPGRADES_LIMIT = 5;

/**
 * The upgrades among the swap results of the deck's weakest cards: each target's best buy-list card by `gain`, a card
 * picked for one target never picked again for another (that target falls to its next card), ranked by `gain` alone
 * (name as tie-break), cut to `limit`.
 *
 * Each target's buy list arrives ranked and cut by gain per dollar (`buyList` in `scoring/rank.ts`), so a target's
 * candidates are already the ones worth their price; the pick across targets is by gain only, never by price.
 */
export function pickUpgrades(results: readonly SwapResult[], limit: number): UpgradeSuggestion[] {
  const taken = new Set<number>();
  const picks: UpgradeSuggestion[] = [];
  for (const result of results) {
    const best = [...(result.buyList ?? [])]
      .sort((a, b) => b.gain - a.gain || a.card.name.localeCompare(b.card.name))
      .find((s) => !taken.has(s.card.id));
    if (!best) continue;
    taken.add(best.card.id);
    picks.push({ ...best, target: result.target });
  }
  return picks.sort((a, b) => b.gain - a.gain || a.card.name.localeCompare(b.card.name)).slice(0, limit);
}

/** Whole cents, so a total at the cap isn't lost to floating point. */
const cents = (usd: number) => Math.round(usd * 100);
/** Scores are rounded to thousandths where they are made: summed as integers, so equal sums compare equal. */
const scoreUnits = (score: number) => Math.round(score * 1000);

/** A card the commander's decks play more often than the deck card it would replace. */
export interface PlayedUpgrade {
  card: CardSummary;
  target: CardSummary;
  /** How often the commander's decks play the incoming card. */
  evidence: CorpusEvidence;
  /** The same for the card it replaces. */
  targetEvidence: CorpusEvidence;
  /** The incoming card's add score. */
  score: number;
}

/**
 * How many cards each gate turned away. Incoming cards are counted once, at the first gate they fail; `cut*` count the
 * cut suggestions left out before pairing; `overTotal` counts pairs that qualified and weren't taken.
 */
export interface UpgradeGates {
  land: number;
  gameChanger: number;
  comboOverBracket: number;
  unpriced: number;
  noRate: number;
  notPlayedMore: number;
  role: number;
  noCutLeft: number;
  overTotal: number;
  cutLand: number;
  cutKept: number;
  cutNoRate: number;
}

/** One card in for one out. */
export type UpgradePair = Pick<PlayedUpgrade, 'card' | 'target'>;

export interface PlayedUpgradesInput {
  /** The cards that could come in, as an add result suggests them. The caller says which: unowned ones, or new ones. */
  incoming: readonly AddSuggestion[];
  /** The deck's cut suggestions, weakest first. */
  cuts: readonly CutSuggestion[];
  /** The tracked roles each deck card fills (`DeckAnalysis.cardRoles`). */
  deckRoles: Readonly<Record<number, readonly string[]>>;
  /** How many cards over its target the deck is, by tracked role; a role at or under its target is absent. */
  surplus: Readonly<Record<string, number>>;
  /** Deck cards never taken out (`keptCards`). */
  keep: ReadonlySet<number>;
  /**
   * Whether the deck's bracket has room for this Game Changer. With it, at most one comes in, and only such a one;
   * without it none does, since several together could pass the bracket.
   */
  allowGameChanger?: ((cardId: number) => boolean) | undefined;
  /** The most the incoming cards may cost together; without it, price is not read. */
  totalUsd?: number | undefined;
  limit: number;
}

export interface PlayedUpgradesResult {
  upgrades: PlayedUpgrade[];
  /** Pairs that passed every gate, before the total and the limit. */
  qualified: number;
  gates: UpgradeGates;
}

/**
 * The deck cards no upgrade takes out: the pieces of its combos, and every card among the cut suggestions that is mass
 * removal, told as Review's removal coverage tells it (the `sweeper` tag), or fills the Removal role. One removal card
 * doesn't answer what another does, so none stands in for one. Null while a cut card's tags aren't loaded, since none
 * could then be called safe to take out.
 */
export function keptCards(
  combos: readonly Pick<DeckCombo, 'pieceIds'>[],
  cuts: readonly CutSuggestion[],
  tagsOf: TagsOf,
  deckRoles: Readonly<Record<number, readonly string[]>>,
): Set<number> | null {
  const kept = new Set<number>(combos.flatMap((combo) => combo.pieceIds));
  for (const { card } of cuts) {
    const tags = tagsOf(card.id);
    if (tags === undefined) return null;
    if (isSweeper(tags) || deckRoles[card.id]?.includes(REMOVAL_ROLE_ID)) kept.add(card.id);
  }
  return kept;
}

/** Why a set of upgrades doesn't hold together. */
export type UpgradeSetProblem = 'bracket' | 'combo' | 'role' | 'score';

/** What the check reads of a deck: its analysis and its Deck stats lines for the tracked roles. */
export interface UpgradeDeck {
  estimatedBracket: Bracket;
  combos: readonly Pick<DeckCombo, 'id' | 'minBracket' | 'alsoNeeded'>[];
  roles: readonly Pick<StatLine, 'key' | 'value' | 'target'>[];
}

/**
 * What the deck with every upgrade of a set applied gets wrong that the set must answer for: it is above the asked
 * bracket, it completes a combo that bracket forbids (one with template pieces can't be told complete), or a tracked
 * role is under its target, as shown, that wasn't before. Null when the set holds.
 */
export function upgradeSetProblem(bracket: Bracket, before: UpgradeDeck, after: UpgradeDeck): UpgradeSetProblem | null {
  if (after.estimatedBracket > bracket) return 'bracket';
  const had = new Set(before.combos.map((c) => c.id));
  if (after.combos.some((c) => c.minBracket > bracket && c.alsoNeeded.length === 0 && !had.has(c.id))) return 'combo';
  const under = (line: { value: number; target: number }) => line.value < Math.round(line.target);
  const wasUnder = new Set(before.roles.filter(under).map((line) => line.key));
  return after.roles.some((line) => under(line) && !wasUnder.has(line.key)) ? 'role' : null;
}

/**
 * The largest part of `upgrades` that holds together: the set is checked whole, and while it fails the pair with the
 * lowest score (the later of equals) is dropped and the rest checked again. `problemOf` answers undefined when the deck
 * couldn't be read, and then nothing is known to hold: null.
 */
export async function upgradesThatHold(
  upgrades: readonly PlayedUpgrade[],
  problemOf: (set: readonly PlayedUpgrade[]) => Promise<UpgradeSetProblem | null | undefined>,
): Promise<PlayedUpgrade[] | null> {
  const left = [...upgrades];
  while (left.length > 0) {
    const problem = await problemOf(left);
    if (problem === undefined) return null;
    if (problem === null) return left;
    const lowest = left.reduce((low, u, i) => (u.score <= left[low]!.score ? i : low), 0);
    left.splice(lowest, 1);
  }
  return left;
}

/**
 * Whether no pick of `set` ever leaves more Deck stats lines off, whichever were picked before it: every mix is graded
 * (`offWith`, the lines off with those swaps made), and each is compared with the same mix less one. The sets are the
 * few swaps on offer at once, so that is a few dozen grades.
 */
export function everyPickHolds<T>(set: readonly T[], offWith: (mix: readonly T[]) => number): boolean {
  const off: number[] = [];
  for (let mix = 0; mix < 2 ** set.length; mix++) {
    off[mix] = offWith(set.filter((_, i) => mix & (1 << i)));
    for (let i = 0; i < set.length; i++) if (mix & (1 << i) && off[mix]! > off[mix ^ (1 << i)]!) return false;
  }
  return true;
}

/** A play rate counted over the commander's own decks, with enough of them to say. */
export const commanderEvidence = (e: CorpusEvidence | null): e is CorpusEvidence => e !== null && e.scope === 'commander' && !e.limited;

/**
 * How many cards over its target the deck is, by tracked role, as Deck stats shows it (a whole number of cards); a role
 * at or under its target is absent. What `PlayedUpgradesInput.surplus` reads.
 */
export function roleSurplus(stats: readonly Pick<StatLine, 'group' | 'key' | 'value' | 'target'>[]): Record<string, number> {
  return Object.fromEntries(
    stats
      .filter((line) => line.group === 'roles' && line.value > Math.round(line.target))
      .map((line) => [line.key, line.value - Math.round(line.target)]),
  );
}

/** Room for floating point in a share compared with `PLAY_MARK_MIN_SHARE`. */
const SHARE_EPSILON = 1e-9;

/**
 * Whether the commander's decks play `incoming` meaningfully more often than `outgoing`, by `minShare` or more
 * (`PLAY_MARK_MIN_SHARE`, the gap that reads "Played more"). A card's decks are only those that could have run it, so
 * both are read over the larger of the two counts, with the outgoing card at its own, higher share: a new card a handful
 * of decks run never passes a card hundreds run.
 */
export function playedMore(incoming: CorpusEvidence, outgoing: CorpusEvidence, minShare: number = PLAY_MARK_MIN_SHARE): boolean {
  if (!comparablePlayRates(incoming, outgoing) || outgoing.commanderDeckCount <= 0) return false;
  const decks = Math.max(incoming.commanderDeckCount, outgoing.commanderDeckCount);
  const gap = incoming.decksWith / decks - outgoing.decksWith / outgoing.commanderDeckCount;
  return gap >= minShare - SHARE_EPSILON;
}

/**
 * Each card worth bringing in with the deck card it would replace, best add score first. In: not a land, not a Game
 * Changer (but for `allowGameChanger`'s one), not one that completes a combo above the bracket, priced under a
 * total, with the commander's own play rate. Out: a cut suggestion that isn't a land (no land comes in to take its
 * place) or a kept card, with its own rate, never used twice; the same card category first, then the weakest. A pair
 * stands only when the decks play the incoming card more often (`playedMore`) and, where the outgoing card fills tracked
 * roles the deck isn't over its target for, the incoming card fills every one of them.
 */
function upgradePairs(input: PlayedUpgradesInput, gates: UpgradeGates): PlayedUpgrade[] {
  const open = input.cuts.filter((c) => {
    if (isFrontLand(c.card.typeLine)) gates.cutLand++;
    else if (input.keep.has(c.card.id)) gates.cutKept++;
    else if (!commanderEvidence(c.corpus)) gates.cutNoRate++;
    else return true;
    return false;
  });
  const surplus = new Map(Object.entries(input.surplus));
  const rolesOut = (c: CutSuggestion) => input.deckRoles[c.card.id] ?? [];
  const keepsRole = (incoming: CardSummary, c: CutSuggestion) => {
    const needed = rolesOut(c).filter((role) => (surplus.get(role) ?? 0) <= 0);
    return needed.every((role) => incoming.roles?.includes(role));
  };
  const pairs: PlayedUpgrade[] = [];
  let gameChangerIn = false;
  const ranked = [...input.incoming].sort((a, b) => b.score.total - a.score.total || a.card.name.localeCompare(b.card.name));
  for (const add of ranked) {
    const evidence = add.corpus;
    if (isFrontLand(add.card.typeLine)) gates.land++;
    else if (add.card.gameChanger && (gameChangerIn || !input.allowGameChanger?.(add.card.id))) gates.gameChanger++;
    else if (add.completesOverBracket?.length) gates.comboOverBracket++;
    else if (input.totalUsd !== undefined && !add.card.price) gates.unpriced++;
    else if (!commanderEvidence(evidence)) gates.noRate++;
    else {
      const beaten = (c: CutSuggestion) => playedMore(evidence, c.corpus!);
      const fits = (c: CutSuggestion) => beaten(c) && keepsRole(add.card, c);
      let at = open.findIndex((c) => cardCategory(c.card.typeLine) === add.category && fits(c));
      if (at < 0) at = open.findIndex(fits);
      if (at < 0) {
        if (open.some(beaten)) gates.role++;
        else if (input.cuts.some((c) => commanderEvidence(c.corpus) && playedMore(evidence, c.corpus))) gates.noCutLeft++;
        else gates.notPlayedMore++;
        continue;
      }
      const out = open.splice(at, 1)[0]!;
      gameChangerIn ||= add.card.gameChanger;
      // A spare card of a role is spent once: the next one out of it has to be replaced in kind.
      for (const role of rolesOut(out)) if (!add.card.roles?.includes(role)) surplus.set(role, (surplus.get(role) ?? 0) - 1);
      pairs.push({ card: add.card, target: out.card, evidence, targetEvidence: out.corpus!, score: add.score.total });
    }
  }
  return pairs;
}

/**
 * Of every set of at most `limit` pairs whose incoming cards together stay within `totalUsd`, the one with the most
 * score in all, then the lower total, then the one that takes the earlier pairs, in the order given. Every set is tried:
 * there are no more pairs than cuts in one response.
 */
function setWithin(pairs: readonly PlayedUpgrade[], totalUsd: number | undefined, limit: number): PlayedUpgrade[] {
  const cap = totalUsd === undefined ? Number.POSITIVE_INFINITY : cents(totalUsd);
  let best: { picks: PlayedUpgrade[]; cost: number; score: number } = { picks: [], cost: 0, score: 0 };
  const picks: PlayedUpgrade[] = [];
  // Taking before leaving visits sets holding the earlier pairs first, so a full tie keeps the first one found.
  const visit = (i: number, cost: number, score: number) => {
    const next = pairs[i];
    if (!next || picks.length === limit) {
      if (score > best.score || (score === best.score && cost < best.cost)) best = { picks: [...picks], cost, score };
      return;
    }
    const price = cents(next.card.price?.usd ?? 0);
    if (cost + price <= cap) {
      picks.push(next);
      visit(i + 1, cost + price, score + scoreUnits(next.score));
      picks.pop();
    }
    visit(i + 1, cost, score);
  };
  visit(0, 0, 0);
  return best.picks;
}

/**
 * Upgrades that stand on the commander's decks: cards they run, each beside one they play meaningfully less. Only pairs
 * that pass every gate are returned, at most `limit` and never filled up to it; with `totalUsd`, that much or less
 * together. Reads the card's own estimate only: no store's price and nothing about who earns from a sale.
 */
export function playedUpgrades(input: PlayedUpgradesInput): PlayedUpgradesResult {
  const gates: UpgradeGates = {
    land: 0,
    gameChanger: 0,
    comboOverBracket: 0,
    unpriced: 0,
    noRate: 0,
    notPlayedMore: 0,
    role: 0,
    noCutLeft: 0,
    overTotal: 0,
    cutLand: 0,
    cutKept: 0,
    cutNoRate: 0,
  };
  const pairs = upgradePairs(input, gates);
  const upgrades = setWithin(pairs, input.totalUsd, input.limit);
  gates.overTotal = pairs.length - upgrades.length;
  return { upgrades, qualified: pairs.length, gates };
}

/** One of the deck's weaker cards with the replacements Swap finds for it. */
export interface UpgradeTarget {
  cut: CutSuggestion;
  replacements: readonly SwapSuggestion[];
}

export interface StraightUpgradesInput {
  targets: readonly UpgradeTarget[];
  /** The tracked roles each deck card fills (`DeckAnalysis.cardRoles`). */
  deckRoles: Readonly<Record<number, readonly string[]>>;
  /** How many cards over its target the deck is, by tracked role (`roleSurplus`). */
  surplus: Readonly<Record<string, number>>;
  /** Deck cards never taken out: combo pieces, and what the player just put in. */
  keep: ReadonlySet<number>;
  /** Cards never brought in: what the player took out or passed on. */
  leaveOut: ReadonlySet<number>;
  /** Whether a deck card is mass removal, which only mass removal stands in for. */
  sweeper: (cardId: number) => boolean;
  /** Whether the deck stands as well with this one swap made. */
  holds: (pair: UpgradePair) => boolean;
  /** The most the incoming cards may cost together; without it, price is not read. */
  totalUsd?: number | undefined;
  limit: number;
}

export interface StraightUpgradesResult {
  upgrades: PlayedUpgrade[];
  /** Pairs that passed every gate but the total. */
  overTotal: number;
  /** Pairs left out only because the deck would stand worse. */
  lowered: number;
}

/**
 * Whether a replacement does the outgoing card's job: it shares `SAME_JOB_MIN_TAGS` of its specific tags outright (a
 * shared parent, "removal" or "ramp", is too loose), at about the same mana value, and is mass removal for mass removal.
 */
export function doesSameJob(target: CardSummary, by: Pick<SwapSuggestion, 'card' | 'matchedTags'>, targetSweeps: boolean): boolean {
  const shared = new Set<string>(by.matchedTags.filter((m) => m.distance === 0).map((m) => m.targetTag.id));
  return (
    shared.size >= SAME_JOB_MIN_TAGS &&
    Math.abs(by.card.manaValue - target.manaValue) <= SAME_JOB_MANA_VALUE_RANGE &&
    (!targetSweeps || SWEEPER_TAG_IDS.some((id) => shared.has(id)))
  );
}

/**
 * Whether a replacement passes every gate of an upgrade that reads the two cards alone: unowned, no twin, no land, and
 * in more of the commander's decks for the same job (`doesSameJob`). `targetSweeps` false reads it loosely, for a
 * reader without the deck card's tags: nothing `straightUpgrades` would take is left out.
 */
export function couldUpgrade(cut: CutSuggestion, by: SwapSuggestion, targetSweeps: boolean): boolean {
  const from = cut.corpus;
  const to = by.corpus;
  if (isFrontLand(cut.card.typeLine) || isFrontLand(by.card.typeLine) || by.owned !== null || by.functionalTwin) return false;
  return commanderEvidence(from) && commanderEvidence(to) && playedMore(to, from) && doesSameJob(cut.card, by, targetSweeps);
}

/**
 * Finish's upgrades (owner, 2026-12-26): a card the player doesn't own that does the job of one in the deck and does it
 * in more of this commander's decks ("a better removal card for this one", never a card for an unrelated one). No land
 * goes either way and no twin comes in; the incoming card keeps every tracked role the deck can't spare. The pairs with
 * the widest gap in play come first, each card used once, then the best set within the total. Reads the card's own
 * estimate only: no store's price and nothing about who earns from a sale.
 */
export function straightUpgrades(input: StraightUpgradesInput): StraightUpgradesResult {
  const share = (e: CorpusEvidence) => e.decksWith / e.commanderDeckCount;
  const candidates = input.targets
    .flatMap(({ cut, replacements }) => {
      if (input.keep.has(cut.card.id)) return [];
      const sweeps = input.sweeper(cut.card.id);
      return replacements.flatMap((by): PlayedUpgrade[] => {
        if (input.leaveOut.has(by.card.id) || !couldUpgrade(cut, by, sweeps)) return [];
        // Both rates are there: `couldUpgrade` reads them.
        const from = cut.corpus!;
        const to = by.corpus!;
        return [{ card: by.card, target: cut.card, evidence: to, targetEvidence: from, score: share(to) - share(from) }];
      });
    })
    .sort((a, b) => b.score - a.score || a.card.name.localeCompare(b.card.name));

  const surplus = new Map(Object.entries(input.surplus));
  const used = new Set<number>();
  const pairs: PlayedUpgrade[] = [];
  let overTotal = 0;
  let lowered = 0;
  for (const pair of candidates) {
    const { card, target } = pair;
    if (used.has(card.id) || used.has(target.id)) continue;
    const lost = (input.deckRoles[target.id] ?? []).filter((role) => !card.roles?.includes(role));
    if (lost.some((role) => (surplus.get(role) ?? 0) <= 0)) continue;
    // A dearer card gives way to the next one that does the job within the total.
    if (input.totalUsd !== undefined && (!card.price || card.price.usd > input.totalUsd)) {
      overTotal++;
      continue;
    }
    if (!input.holds(pair)) {
      lowered++;
      continue;
    }
    used.add(card.id).add(target.id);
    // A spare card of a role is spent once.
    for (const role of lost) surplus.set(role, (surplus.get(role) ?? 0) - 1);
    pairs.push(pair);
  }
  const upgrades = setWithin(pairs, input.totalUsd, input.limit);
  return { upgrades, overTotal: overTotal + pairs.length - upgrades.length, lowered };
}
