import type {
  AddSuggestion,
  BracketSignals,
  BuildBasics,
  BuildCard,
  BuildCost,
  BuildFeasibility,
  BuildFill,
  BuildOrigin,
  CardCategory,
  CardId,
  ComboSuggestion,
  IsoDateTime,
  RecContext,
  ScoreBreakdown,
  StatTargets,
  TagRef,
} from '../contract';
import type { Availability } from '../collection/availability';
import { COLOR_ORDER } from '../formats/commander/color-identity';
import {
  bracketSignals,
  CEDH_BAND_INDEX,
  askedBandOf,
  type BracketBand,
  CEDH_BRACKET,
  comboMinBracket,
  competitiveShare,
  isTournament,
  readPower,
  powerCeiling,
  withinPower,
  changeGuard,
  liftCards,
  powerBracket,
  estimateBracket,
  categoryLimit,
  extraTurnLimit,
  gameChangerLimit,
  isCheckedComplete,
  type ComboFacts,
} from '../formats/commander/bracket';
import { COMMANDER_DECK_SIZE } from '../formats/commander/validate';
import { cardCategory, roleGap, roleShortfalls } from './add';
import { affinityTracker, deckAffinity, type DeckCardWeight, type PairLifts } from './affinity';
import type { ScoringConfig } from './config';
import { commanderShare, corpusComponent, neutralCorpusValue, shrunkInclusion } from './corpus';
import { effectiveCapUsd, withinBudget } from './budget';
import {
  bracketExclusions,
  comboUnits,
  comboWinRoute,
  isCreatureLine,
  overBracket,
  supportsFinish,
  winRoutes,
  type WinPlan,
  type DeckBracketFacts,
} from './combos';
import type { RoleTarget } from './cut';
import { curveBucket, curveShortfall, deckCurve, isFrontLand, statCardType, type StatCardType } from './curve';
import { CURVE_CARDS_OFF_MAX, CURVE_LINE, curveCardsOff } from '../journey/deck-tally';
import { castOnCurve, manaLetters, type CastOnCurve, type ManaCard, type ManaEntry } from '../journey/mana-base';
import {
  bandsBroken as cardBandsBroken,
  colourDeficits,
  colourNeeds,
  lowerEdge,
  shortColoursMade as cardShortColoursMade,
  upperEdge,
  type BandCounts,
  type BandTargets,
} from './bands';
import {
  ADD_CATEGORIES,
  completeACombo,
  curveTargetsFor,
  identityMaskOf,
  blendPlayRates,
  learnedScorer,
  mainDeckIds,
  owningOf,
  byStaple,
  stapleOf,
  roleTargetsFor,
  type CardPlayRates,
  type GradeInputsOf,
  type RankCard,
  type RankCorpus,
} from './rank';
import { groupCorpus } from './groups';
import { gatePairLifts } from './pair-gate';
import { reachBracket, type Limit, type ReachBy, type ReachCard } from './reach';
import { blendScore } from './swap';

export { pairGateRate } from './pair-gate';

/**
 * Build a deck from a commander and a bracket (T063). A pure function over loaded rows, so
 * the app, the regression fixtures and the offline evaluation all build with the same code:
 *
 * 1. Skeleton: the land and basic land counts the commander's decks run (a typical count for its colours until they
 *    count, `app_config.scoring.build`), the role targets and the curve, and with `statTargets` the card types and
 *    curve Deck stats grades the deck against, so a build passes the check the player sees next.
 * 2. Kept cards first, in the order given, never taken out again. Then the cards every deck runs
 *    (`app_config.brackets.everyDeck`: Sol Ring, Command Tower, Arcane Signet), whenever the build may place them, whatever they score.
 * 3. Power first, at bracket 3 and up (T130), before the role quotas so their fills can't crowd it out; brackets 1
 *    and 2 skip it:
 *    - the win condition: the best supported win route (a finisher or a complete combo with a payoff) placed as a unit,
 *      every missing piece or none, reading the board the deck is headed for (the creature target, capped by the
 *      creatures the deck holds or may still take within the bracket and budget). Only when that board is wide enough
 *      for a combat or drain finish: otherwise the route waits for the role quotas, as do the Combos. When none fits,
 *      it is tried once more after the role quotas, on the board they made;
 *    - the bracket's Game Changers, best first above `qualityFloor`, the route's own counting toward the allowance;
 *    - the Combos step: up to `build.extraCombos` complete combos that fit the commander, each a unit through the
 *      route's preflight, right after the route. Off while the key is unset or 0.
 *    A combo, as the route or in the Combos step, goes in only when the commander's decks play it
 *    (`playedWithCommander`): every two of its pieces other than the commander are a pair in the commander's own pair
 *    table, and with the commander a piece, every other piece has commander synergy above 0. Without the commander's
 *    pairs no combo goes in. Combat and drain finishes don't need it.
 * 4. Role quotas: while a role is under its target (or its band's low edge, `roleFill`), the best card by m(c | picks)
 *    among those filling it. Then card types, then curve bars, up to the low edge of their bands the same way, without
 *    pushing another line over its own.
 * 5. The remaining spells, greedy: each step picks the card with the highest m(c | picks), the add score
 *    (`weights.add`) against the deck so far, so role, curve and affinity needs move with every pick, among the cards
 *    that keep every role, card type and curve bar inside its band (any card when none does: a weak card beats an empty
 *    slot). A card that would break a bracket rule is skipped: here every rule is a limit, since the player asked for
 *    that bracket. The score is the learned row's or the blend's per mode (`build.scorer`, T127), with the pairs behind
 *    the pair gate when one is set (`gatedLifts`).
 *    When the spells still read as a bracket under the one asked, at 3 and 4 with `build.reachBracket` on, the smallest
 *    change that lands on it exactly is made to them (`reach.ts`): a complete combo that needs nothing more than its
 *    pieces, more Game Changers or stronger cards, from what the build may place and pay for. Then the lands are laid.
 *    With it on, a combo the commander's decks don't play may also be the win route, ranked behind the ones they do.
 * 6. The mana base: nonbasic lands, those making a colour still short of its source target first (Karsten's number,
 *    capped by `colourSourceCaps`), leaving the basic land count. The best scoring goes in first. A land
 *    that always enters tapped competes only while it makes more of the short colours than the best land that can enter
 *    untapped, up to as many as the commander's decks run (`tappedCap`); otherwise it goes in only while no
 *    land that can enter untapped makes any short colour, and never with no colour short. Each basic goes to the
 *    colour furthest under its target, the rest split by the spells' mana symbols; when no split meets every target,
 *    basics then move into the short colours that cast more of the deck's cards on curve (`castOnCurve`), never at a commander's cost.
 * 7. From a collection, nonland picks go on while the collection has cards left (a weak owned card beats an empty slot),
 *    but nonbasic lands stop once the best one left scores under `qualityFloor`, leaving those slots to basics, unless
 *    basics can't finish the mana base: a land under the floor still goes in while a colour would stay short of its
 *    sources or the basics would sit over their band, the two lines Fix would otherwise repair with the same lands. What
 *    stays open is the feasibility report, with the Deck stats lines the collection left short, and
 *    `fill: 'value'` fills the open slots with unowned cards by score above the floor per dollar.
 * 8. A line the player opened to buying (`context.buyFor`) goes on from unowned cards, best score first, once the
 *    collection has no more for it: a role up to its target, a card type or curve bar up to the low edge of its band,
 *    a colour's sources from lands that make it, and nonbasic lands for 'basicLands'.
 * 9. A budget (`context.budget`, T091) holds every unowned placement to the card cap and to the spend left, which each
 *    one lowers by its price; unpriced unowned cards stay out. A commander the collection doesn't hold is paid out of
 *    the spend first (`lessCommanders`). It is for a whole deck: no purchase may take the money the
 *    open spell and nonbasic land slots need at the lowest prices left (`leavesEnough`), so a build stays short only when
 *    the budget can't buy enough spells. When the money runs short the deck is built several times, each holding a
 *    card to fewer fair shares of the money left, and the best whole deck is kept (`buildDeck`). With a collection the budget stands in for `buyFor`:
 *    every line goes on from unowned cards within it, so a spend of 0 leaves every gap a gap. What the money can't
 *    fill stays open.
 * 10. A report, not a step: the combos the finished build is one card short of, within the bracket and the budget, for
 *    the player to add. Build places none of them.
 */

/** A basic land's colour: one of WUBRG, or C for Wastes. */
export type BasicColour = 'W' | 'U' | 'B' | 'R' | 'G' | 'C';

/** The basic land for each colour (Wastes for a colourless deck). */
export const BASIC_LAND_NAMES: Readonly<Record<BasicColour, string>> = {
  W: 'Plains',
  U: 'Island',
  B: 'Swamp',
  R: 'Mountain',
  G: 'Forest',
  C: 'Wastes',
};

const COLOURS = [...COLOR_ORDER] as ('W' | 'U' | 'B' | 'R' | 'G')[];
/** Deck stats line keys a build reports as gaps and reads from `buyFor`, beside role ids and card types. */
const BASIC_LANDS_LINE = 'basicLands';
const SOURCES_PREFIX = 'sources:';
const MANA_SYMBOL = /\{([^}]+)\}/g;
const round2 = (n: number) => Math.round(n * 100) / 100;
/** Half a cent: sums of prices carry a little floating point noise. */
const MONEY_ROUNDING = 0.005;

/**
 * Coloured mana symbols in a mana cost, per colour. A hybrid symbol splits evenly between its colours ({W/U} is half
 * each); a Phyrexian or two-generic symbol counts for its one colour ({W/P}, {2/W}); colourless and generic count for
 * nothing. A split card's halves both count.
 */
export function manaSymbols(manaCost: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [, symbol] of manaCost.matchAll(MANA_SYMBOL)) {
    const colours = (symbol ?? '').split('/').filter((part) => COLOURS.includes(part as (typeof COLOURS)[number]));
    for (const colour of colours) out.set(colour, (out.get(colour) ?? 0) + 1 / colours.length);
  }
  return out;
}

/**
 * Basic lands per colour: each colour of the identity gets its share of the spells' coloured mana symbols, rounded by
 * largest remainder (ties in WUBRG order), so a colour no spell asks for gets none. Without any symbols the basics split
 * evenly; a colourless identity gets Wastes.
 */
export function splitBasics(count: number, identityMask: number, symbols: ReadonlyMap<string, number>): Map<BasicColour, number> {
  const colours = COLOURS.filter((_, i) => (identityMask & (1 << i)) !== 0);
  if (count <= 0) return new Map();
  if (colours.length === 0) return new Map([['C', count]]);
  const raw = colours.map((c) => symbols.get(c) ?? 0);
  const sum = raw.reduce((a, b) => a + b, 0);
  const weights = sum > 0 ? raw : colours.map(() => 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const exact = weights.map((w) => (count * w) / total);
  const whole = exact.map(Math.floor);
  let left = count - whole.reduce((a, b) => a + b, 0);
  const byRemainder = exact.map((e, i) => ({ i, rest: e - Math.floor(e) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of byRemainder) {
    if (left <= 0) break;
    whole[i] = (whole[i] ?? 0) + 1;
    left--;
  }
  return new Map(colours.flatMap((c, i) => ((whole[i] ?? 0) > 0 ? [[c, whole[i] ?? 0] as const] : [])));
}

/** A move of one basic must raise the mean chance of casting a card on curve by more than this: rounding never decides. */
const CAST_MEAN_STEP = 1e-9;

/** Colours in an identity mask. */
const colourCount = (mask: number) => COLOURS.filter((_, i) => (mask & (1 << i)) !== 0).length;

/**
 * Lands and basic lands to aim for: the commanders' decks as they earn a share (`commanderShare`, as role targets
 * move), the typical count for the identity's colours (`app_config.scoring.build`) for the rest. Basics never exceed lands.
 */
export function landTargets(corpus: RankCorpus, identityMask: number, scoring: ScoringConfig): { lands: number; basics: number } {
  const colours = colourCount(identityMask);
  const share = commanderShare(corpus.effectiveDeckCount, corpus.settings);
  const blend = (ours: number | null | undefined, typical: number) =>
    Math.round(ours === null || ours === undefined ? typical : share * ours + (1 - share) * typical);
  const lands = blend(corpus.landCount, scoring.build.landCounts[colours] ?? 0);
  return { lands, basics: Math.min(lands, blend(corpus.basicLandCount, scoring.build.basicLandCounts[colours] ?? 0)) };
}

/**
 * The pairs a build reads behind the pair gate (`build.pairGatePlayedMin`, T127): an all-deck pair only when both its
 * cards reach the threshold by their played rate (`pairGateRate`, read at `band`). The commander's own pairs always
 * count unless `build.pairGateOwnPairs` gates them the same way (T145). No gate when none is set, or for a commander
 * under `minDecks` effective decks, whose own rates are too thin to say which cards it plays.
 */
export function gatedLifts(
  lifts: PairLifts,
  rates: ReadonlyMap<number, CardPlayRates>,
  corpus: Pick<RankCorpus, 'effectiveDeckCount' | 'settings' | 'bandDeckCounts'>,
  scoring: ScoringConfig,
  band: BracketBand,
): PairLifts {
  const { pairGatePlayedMin, pairGateBands, pairGateOwnPairs } = scoring.build;
  return gatePairLifts(lifts, rates, corpus, pairGatePlayedMin, pairGateBands, band, pairGateOwnPairs);
}

/** Build's two modes, each with a scorer of its own: from a collection's cards, or from every card. */
export type BuildMode = 'collection' | 'allCards';
/** What scores a build's nonland cards: the card grade's row (`buildLearned`), the learned row (`learned`) or the blend. */
export type BuildScorer = 'grade' | 'learned' | 'blend';

/**
 * Which score ranks a mode's nonland cards: the card grade's row when the mode's switch (`build.grade`) is on and the
 * request carried the grade's inputs; else the learned add score, when a ranker is set and the mode's scorer
 * (`build.scorer`) doesn't ask for the blend; the blend otherwise. `buildDeck` and the admin's "How Build works" both
 * ask here, so the page can't name another one.
 */
export function buildScorerOf(
  scoring: Pick<ScoringConfig, 'build' | 'learned' | 'buildLearned'>,
  mode: BuildMode,
  hasGradeInputs: boolean,
): BuildScorer {
  if (hasGradeInputs && scoring.build.grade?.[mode] === true && scoring.buildLearned) return 'grade';
  return scoring.build.scorer?.[mode] !== 'blend' && scoring.learned ? 'learned' : 'blend';
}

/** Pair data for a build: the pairs among its candidates and every candidate's weight. */
export interface BuildAffinity {
  lifts: PairLifts;
  weights: ReadonlyMap<number, DeckCardWeight>;
}

/** Which lands enter tapped (T144), by card id. A land in neither set enters untapped. */
export interface LandEntry {
  /** Lands that always enter tapped (Tagger `tapland`, not `conditional-tapland`): the ones Build limits. */
  tapped: ReadonlySet<number>;
  /**
   * Lands that may enter untapped on a condition: shock, check, fast lands (Tagger `conditional-tapland`). Build picks
   * them as it picks untapped lands (T163): their play rate already says how often the condition is met.
   */
  mayTap: ReadonlySet<number>;
}

/** Deck stats' creature line: its target is the board a win route chosen before the fill reads (T130). */
const CREATURE_TYPE: StatCardType = 'creature';
/** Colourless mana's letter in `producedMana`. */
const COLOURLESS = 'C';
/** Brackets up to this one ask for nothing a deck could fall short of: every deck reads as 2 or more. */
const GROUP_WITHOUT_FLOOR = 2;

export interface BuildInput {
  /** Include route diagnostics in offline evaluations. */
  includeWinPlan?: boolean;
  /** Exclusive competitive-share ceiling for this bracket. Absent until the caller has calibrated cuts. */
  powerLimit?: { cuts?: import('../formats/commander/bracket').PowerCuts; ceiling: number; target?: number; rate: (id: number) => number };
  /** The commanders, the bracket, Game Changers, the collection; its main cards are cards to keep. */
  context: RecContext;
  /** Candidates in pool order: the collection's pool with a collection, everyone's without one. */
  poolIds: readonly number[];
  /**
   * The open pool, for `fill: 'value'`: candidates the collection doesn't supply. Its lands also count toward how many
   * always-tapped lands the commander's decks run, whether or not anything is bought.
   */
  fillIds?: readonly number[];
  /** Rows for the commanders, the kept cards, both pools and the missing pieces of the combos. */
  cards: ReadonlyMap<number, RankCard>;
  rates: ReadonlyMap<number, CardPlayRates>;
  roles: ReadonlyMap<number, readonly string[]>;
  corpus: RankCorpus;
  roleTargets: readonly RoleTarget[];
  roleTags: ReadonlyMap<string, TagRef>;
  scoring: ScoringConfig;
  availability: Availability | null;
  standIns?: ReadonlyMap<number, RankCard>;
  /**
   * The bracket rules and the combos among the candidates: complete ones (every named piece a candidate, a kept card or
   * a commander, commander pieces only as commanders) and those one card short of that, with the missing card's row.
   */
  bracketFacts: DeckBracketFacts;
  affinity: BuildAffinity | null;
  /** Each basic land's row by colour. */
  basics: ReadonlyMap<BasicColour, RankCard>;
  /**
   * How the candidate lands enter (`serving_build_part`, from Tagger): those that always enter tapped and those
   * that may. Build takes an always-tapped land ahead of the others only where it makes more of the short colours, up to
   * as many as the commander's decks run, and otherwise only while no land that can enter untapped makes any short colour.
   * With none short it takes only lands that can enter untapped. Absent: every land reads as untapped.
   */
  landEntry?: LandEntry | null;
  fill?: BuildFill;
  /** Each card's global staple score (`card_stats`), 0..1 (T083): breaks ties between equal scores (`stapleOf`). */
  staples?: ReadonlyMap<number, number> | null;
  /**
   * Deck stats' targets for these commanders: the build keeps its card types and curve inside their bands. Null or
   * absent: roles only.
   */
  statTargets?: StatTargets | null;
  /** The current month, 'YYYY-MM' (`monthOf`): cards' ages for a v2 learned ranker, which requires it. */
  month?: string | null;
  /**
   * Each candidate's card grade inputs under these commanders (T131): a v5 row reads them. With the mode's `build.grade`
   * on they turn the grade's row on, and without them the mode keeps its scorer; a v5 `learned` row (evaluations)
   * requires them. Other rows and the blend never call it.
   */
  gradeInputs?: GradeInputsOf | null;
  /**
   * How far role quotas fill (T122, evaluation only): 'target' (the default) to the rounded target, 'lowEdge' only to the
   * low edge of the role's band, as card types and curve bars fill; the greedy fill decides the rest.
   */
  roleFill?: 'target' | 'lowEdge';
}

export interface BuildRanking {
  winPlan?: WinPlan;
  /** What brought a build that fell short up to the bracket asked (`build.reachBracket`); absent when nothing had to. */
  reachedBy?: ReachBy;
  groups: { category: CardCategory; cards: BuildCard[] }[];
  basics: BuildBasics[];
  landTarget: number;
  combos: ComboSuggestion[];
  estimatedBracket: RecContext['bracket'];
  bracketSignals: BracketSignals;
  feasibility: BuildFeasibility;
  fillCost?: BuildCost;
}

const NO_STAND_INS: ReadonlyMap<number, RankCard> = new Map();

/**
 * The most a card may cost on each try at a deck within a budget, in fair shares: the money left over the slots left
 * (owner, 2026-12-25). No limit is best when little is left to buy; four lets a few dear cards in; 1.2 keeps every card
 * near the average and buys the most good ones. Tries, not weights: the deck that comes out best is kept (`buildDeck`).
 */
const FAIR_SHARE_TRIES = [Number.POSITIVE_INFINITY, 4, 2, 1.2] as const;

/** How one try at a deck shops, and whether the money ever kept a card out. */
interface Purse {
  fairShares: number;
  short: boolean;
}

/** A deck's worth to compare tries by: the add scores of its cards as each was picked. An open slot adds nothing. */
const deckScore = (deck: BuildRanking) => deck.groups.reduce((sum, g) => sum + g.cards.reduce((s, c) => s + c.score.total, 0), 0);

/**
 * Builds a deck. Deterministic: ties break on the staple score (T083), then name, then id.
 *
 * With money to spend, buying best first spends it on a few cards and leaves the lowest-priced ones for the rest. So when
 * the money runs short the deck is built once per `FAIR_SHARE_TRIES`, and the best whole deck is kept: the fewest open
 * slots, then on the bracket asked, then the most add score. A budget that never keeps a card out is one build.
 */
export function buildDeck(given: BuildInput): BuildRanking {
  const input = lessCommanders(given);
  if (!(input.context.budget?.spendLeftUsd ?? 0)) return build(input);
  const { bracket } = input.context;
  const [first, ...others] = FAIR_SHARE_TRIES;
  const purse: Purse = { fairShares: first, short: false };
  let best = build(input, undefined, purse);
  if (!purse.short) return best;
  for (const fairShares of others) {
    const next = build(input, undefined, { fairShares, short: false });
    const slots = best.feasibility.open - next.feasibility.open;
    const landed = Number(next.estimatedBracket === bracket) - Number(best.estimatedBracket === bracket);
    if ((slots || landed || deckScore(next) - deckScore(best)) > 0) best = next;
  }
  return best;
}

/**
 * The input with the commanders paid for out of the money to spend: one the collection doesn't hold is bought with the
 * deck, so the spend limit covers it too, as the shopping list, Review's total and the round's spend count it. The card
 * cap doesn't apply to it: the player chose it. An unpriced one takes nothing.
 */
function lessCommanders(input: BuildInput): BuildInput {
  const { context, cards, availability } = input;
  const left = context.budget?.spendLeftUsd;
  if (left === undefined) return input;
  // The very card, not a twin standing in: the cart buys the commander by name.
  const held = (id: number) => {
    const owning = availability?.of(id);
    return (owning?.status === 'available' || owning?.status === 'conflict') && owning.cardId === id;
  };
  const usd = [...new Set<number>(context.deck.commanders)]
    .filter((id) => !held(id))
    .reduce((sum, id) => sum + (cards.get(id)?.summary.price?.usd ?? 0), 0);
  if (usd === 0) return input;
  return { ...input, context: { ...context, budget: { ...context.budget, spendLeftUsd: Math.max(0, round2(left - usd)) } } };
}

/** A build's spells already chosen: the ones a first pass picked, with the change that reaches the bracket asked. */
interface ChosenSpells {
  spells: readonly { id: number; origin: BuildOrigin }[];
  winPlan: WinPlan | undefined;
  by: ReachBy;
}

function build(input: BuildInput, chosen?: ChosenSpells, purse?: Purse): BuildRanking {
  const { context, cards, rates, roles, corpus, scoring, availability, bracketFacts, fill = 'none' } = input;
  const standIns = input.standIns ?? NO_STAND_INS;
  const bracket = context.bracket;
  /** Tournament play: bracket 5 with the Tournament (cEDH) switch on (v49). */
  const tournament = isTournament(bracket, context.competitive);
  const rules = bracketFacts.rules;
  const cuts = rules.powerCuts;
  // Unlimited (5 without the switch) aims as high as bracket 4 does; only tournament play aims at the cEDH group's share.
  const targetGroup = (tournament ? CEDH_BRACKET : Math.min(bracket, CEDH_BRACKET - 1)) as 3 | 4 | 5;
  const power =
    input.powerLimit ??
    (cuts && bracketFacts.catalog
      ? {
          cuts,
          ceiling: powerCeiling(bracket, cuts),
          target: bracket <= 2 ? 0 : cuts[targetGroup],
          rate: (id: number) => bracketFacts.catalog?.get(id)?.rate ?? 0,
        }
      : undefined);
  const commanders = [...new Set(context.deck.commanders as number[])];
  const commanderSet = new Set(commanders);
  const slots = COMMANDER_DECK_SIZE - commanders.length;
  const mask = identityMaskOf(context, cards);
  const fromCollection = availability !== null;
  // The Deck stats lines the player opened to unowned cards. A budget opens every line, within it.
  const budgeted = effectiveCapUsd(context.budget) !== null;
  const buyFor: ReadonlySet<string> = new Set(fromCollection && !budgeted ? (context.buyFor ?? []) : []);
  const buys = (line: string) => (fromCollection && budgeted) || buyFor.has(line);
  const cardCap = context.budget?.cardCapUsd;
  /** Money left to spend; undefined without a spend budget. Each unowned placement lowers it. */
  let spendLeft = context.budget?.spendLeftUsd;
  const floor = scoring.build.qualityFloor;
  /** Whether a build that falls short of its bracket looks for what would reach it. Tournament play has its own pace. */
  const reaches = scoring.build.reachBracket === true && !tournament;
  /**
   * Whether picks chase the bracket's power before anything else. Not with money to spend where the bracket is reached
   * afterwards by the smallest change (`reach.ts`): chasing it first buys dear cards the commander's decks rarely play.
   */
  const chasesPower = !(reaches && (spendLeft ?? 0) > 0 && bracket > GROUP_WITHOUT_FLOOR && bracket < CEDH_BRACKET);
  const excluded = bracketExclusions(bracketFacts, bracket);
  const everyDeck = bracketFacts.cards.everyDeck ?? [];
  const gcLimit = context.includeGameChangers ? gameChangerLimit(bracket, rules) : 0;
  const turnLimit = extraTurnLimit(bracket, rules);
  // The corpus the land target and role quotas aim at (T143): the asked bracket's group with the switch on. Scores,
  // the skeleton's curve and the pair gate keep the overall corpus.
  const aim = scoring.corpus.bandTargets && corpus.groups ? groupCorpus(corpus, askedBandOf(bracket, context.competitive)) : corpus;
  const { lands: landTarget, basics: basicTarget } = landTargets(aim, mask, scoring);
  const nonlandSlots = slots - landTarget;
  const targets = roleTargetsFor(input.roleTargets, aim, scoring.skeleton.edhrecPrior);
  const curve = curveTargetsFor(corpus, scoring);
  const roleLabels = new Map(targets.map((t) => [t.roleId, t.label]));
  const roleTargetOf = new Map(targets.map((t) => [t.roleId, t.target]));
  const typeTargets = new Map((input.statTargets?.types ?? []).map((t) => [t.cardType, t.target]));
  // Deck stats' curve, bar by mana value; the skeleton's own curve (above) still scores the picks.
  const curveBars = input.statTargets?.curve ?? null;
  const colourCap = scoring.build.colourSourceCaps[colourCount(mask)] ?? null;
  const isLand = (id: number) => isFrontLand(cards.get(id)?.summary.typeLine ?? '');
  const isGameChanger = (id: number) => cards.get(id)?.summary.gameChanger ?? bracketFacts.catalog?.get(id)?.gameChanger ?? false;

  // The deck so far (kept cards and picks, never basics or commanders) and what the rules and scores track about it.
  const deck: number[] = [];
  const inDeck = new Set<number>();
  const shown = new Set<number>();
  const origins = new Map<number, BuildOrigin>();
  const pickScores = new Map<number, AddSuggestion>();
  const roleCounts = new Map<string, number>();
  const curveCounts = new Map<string, number>();
  const typeCounts = new Map<string, number>();
  let gameChangers = commanders.filter(isGameChanger).length;
  let extraTurns = commanders.filter((id) => bracketFacts.cards.extraTurns.has(id)).length;
  // Game Changers per official category (T141), commanders included, against each category's own limit.
  const categoryOf = (id: number) => bracketFacts.cards.gameChangerCategories?.get(id);
  const categoryCounts = new Map<string, number>();
  const countCategory = (id: number) => {
    const category = categoryOf(id);
    if (category) categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
  };
  commanders.forEach(countCategory);
  /** Whether the deck has room for these cards' categories on top of what it holds. */
  const categoryRoom = (ids: readonly number[]) => {
    const adding = new Map<string, number>();
    for (const id of ids) {
      const category = categoryOf(id);
      if (category) adding.set(category, (adding.get(category) ?? 0) + 1);
    }
    return [...adding].every(([category, n]) => (categoryCounts.get(category) ?? 0) + n <= categoryLimit(category, bracket, rules));
  };
  // The pairs the build reads, behind the pair gate (`build.pairGatePlayedMin`) when one is set.
  const pairs = input.affinity
    ? {
        lifts: gatedLifts(input.affinity.lifts, rates, corpus, scoring, askedBandOf(bracket, context.competitive)),
        weights: input.affinity.weights,
      }
    : null;
  const tracker = pairs ? affinityTracker(pairs.lifts, pairs.weights, scoring.affinity) : null;

  // Combos by piece, for the over-bracket check: only those the build could complete and the rules can check.
  const checkable = bracketFacts.combos.filter((c) => c.templateNames.length === 0 && c.missing === null);
  const combosByCard = new Map<number, ComboFacts[]>();
  for (const c of checkable) for (const id of c.pieces) combosByCard.set(id, [...(combosByCard.get(id) ?? []), c]);
  const held = (id: number) => inDeck.has(id) || commanderSet.has(id);

  const corpusValues = new Map<number, number | null>();
  const corpusOf = (id: number): number | null => {
    if (!corpusValues.has(id)) {
      const r = blendPlayRates(cards.get(id), rates.get(id), corpus, askedBandOf(bracket, context.competitive), scoring);
      const value = r
        ? (corpusComponent(
            {
              commanderRate: r.commanderRate,
              commanderDeckCount: r.commanderDeckCount,
              baseline: r.baseline,
              baselineDeckCount: r.baselineDeckCount,
              hasExternalPrior: r.hasExternalPrior,
            },
            corpus.settings,
            scoring.corpus,
          )?.value ?? null)
        : null;
      corpusValues.set(id, value);
    }
    return corpusValues.get(id) ?? null;
  };
  // Cards too new for play data score like a typical candidate, as in adds.
  const neutralCorpus = neutralCorpusValue(
    input.poolIds.flatMap((id) => {
      const v = corpusOf(id);
      return v === null ? [] : [v];
    }),
    scoring.corpus,
  );

  // Nonland cards score by the mode's row, or by the blend without one (`buildScorerOf`).
  const scorer = buildScorerOf(scoring, fromCollection ? 'collection' : 'allCards', !!input.gradeInputs);
  const rows = { grade: scoring.buildLearned ?? null, learned: scoring.learned ?? null, blend: null };
  const learned = learnedScorer(
    rows[scorer],
    [...new Set([...input.poolIds, ...(input.fillIds ?? [])])].map((cardId) => ({ cardId, rates: rates.get(cardId) ?? null })),
    cards,
    corpus,
    input.staples,
    { bracket, competitive: context.competitive, month: input.month, grade: input.gradeInputs ?? null },
  );

  /** m(c | deck): the add score against a deck's role shortfalls, curve and affinity. */
  const marginal = (
    id: number,
    affinity: ReturnType<typeof deckAffinity>,
    shortfalls: ReadonlyMap<string, number>,
    buckets: ReadonlyMap<string, number>,
  ) => {
    const card = cards.get(id) as RankCard;
    const { gap, roleIds } = roleGap([...(roles.get(id) ?? [])], shortfalls);
    const land = isFrontLand(card.summary.typeLine);
    const fitted = learned?.(id, affinity ? affinity.value : null);
    if (fitted) return { score: fitted, roleIds, pairedWith: affinity?.pairedWith ?? [] };
    const score: ScoreBreakdown = blendScore(
      {
        tag: null,
        manaValue: null,
        staple: stapleOf(input.staples, id),
        corpus: round2(corpusOf(id) ?? neutralCorpus),
        votes: null,
        role: round2(gap),
        curve: curve && !land ? round2(curveShortfall(curve, buckets, card.summary.manaValue)) : null,
        deck: affinity ? round2(affinity.value) : null,
      },
      scoring.weights.add,
    );
    return { score, roleIds, pairedWith: affinity?.pairedWith ?? [] };
  };

  const suggestionOf = (id: number, scored: ReturnType<typeof marginal>): AddSuggestion => {
    const card = cards.get(id) as RankCard;
    const owning = owningOf(card, availability, standIns);
    return {
      card: owning.summary,
      category: cardCategory(card.summary.typeLine),
      score: scored.score,
      corpus: rates.get(id)?.evidence ?? null,
      fillsRoles: scored.roleIds.flatMap((roleId): TagRef[] => {
        const tag = input.roleTags.get(roleId);
        return tag ? [{ ...tag, label: roleLabels.get(roleId) ?? tag.label }] : [];
      }),
      owned: owning.owned,
      ...(owning.conflicts ? { conflicts: owning.conflicts } : {}),
      ...(scored.pairedWith.length > 0 ? { pairedWith: scored.pairedWith.map((p) => p as CardId) } : {}),
    };
  };

  let competitiveTotal = 0;
  let countedSpells = 0;
  const take = (id: number, origin: BuildOrigin) => {
    if (power && !isLand(id)) {
      competitiveTotal += power.rate(pickScores.get(id)?.card.id ?? id);
      countedSpells++;
    }
    deck.push(id);
    inDeck.add(id);
    origins.set(id, origin);
    for (const role of roles.get(id) ?? []) roleCounts.set(role, (roleCounts.get(role) ?? 0) + 1);
    const card = cards.get(id);
    if (card && !isFrontLand(card.summary.typeLine)) {
      const bucket = curveBucket(card.summary.manaValue);
      curveCounts.set(bucket, (curveCounts.get(bucket) ?? 0) + 1);
      const type = statCardType(card.summary.typeLine);
      if (type) typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
    }
    if (isGameChanger(id)) gameChangers++;
    if (bracketFacts.cards.extraTurns.has(id)) extraTurns++;
    countCategory(id);
    tracker?.add(id);
  };

  // Kept cards first, in the order given; basic lands among them are left to the land step. A kept card no Commander
  // deck under these commanders may hold (not legal, outside their colours) stays out: the build is a legal 99.
  for (const id of mainDeckIds(context)) {
    const card = cards.get(id);
    if (!card || card.isBasicLand || commanderSet.has(id) || inDeck.has(id)) continue;
    if (!card.legal || (card.colorIdentity & ~mask) !== 0) continue;
    take(id, 'kept');
    shown.add(id);
  }

  let winPlan: WinPlan | undefined;
  // Once a non-combo finish is reserved at 4, later picks can complete
  // loops that feed that finish, but should not assemble an unrelated win.
  const unrelatedLoop = (combo: ComboFacts) => {
    if (bracket !== 4 || !winPlan || (winPlan.kind !== 'combat' && winPlan.kind !== 'drain')) return false;
    if (combo.pieces.some((id) => winPlan?.pieces.includes(id))) return false;
    return !supportsFinish(combo, winPlan.kind, rules);
  };

  /**
   * Whether a card may join the deck now: the hard rules, and every bracket rule as a limit. An owned twin standing in
   * is the card that goes in the deck, so it is checked too: one copy can't fill two slots, and a twin can't carry a
   * rule its stand-in breaks.
   */
  const allowed = (id: number, checkPowerAsGroup = false) => {
    const card = cards.get(id);
    if (!card || card.isBasicLand || !card.legal || (card.colorIdentity & ~mask) !== 0) return false;
    const shownId = availability ? owningOf(card, availability, standIns).summary.id : id;
    if (!checkPowerAsGroup && power && !isLand(id)) {
      // Kept cards may already exceed the ceiling. Allow a strict reduction until back within it.
      const next = (competitiveTotal + power.rate(shownId)) / (countedSpells + 1);
      if (!withinPower(countedSpells ? competitiveTotal / countedSpells : 0, next, power.ceiling)) return false;
    }
    const ids = shownId === id ? [id] : [id, shownId];
    return ids.every((x) => {
      if (held(x) || shown.has(x) || excluded.has(x)) return false;
      if (isGameChanger(x) && gameChangers >= gcLimit) return false;
      if (!categoryRoom([x])) return false;
      if (bracketFacts.cards.extraTurns.has(x) && extraTurns >= turnLimit) return false;
      return !(combosByCard.get(x) ?? []).some(
        (c) => (overBracket(c, bracket, rules) || unrelatedLoop(c)) && c.pieces.every((p) => p === x || held(p) || shown.has(p)),
      );
    });
  };
  /** What the collection makes of a card: the card (or the twin standing in) when a copy is free. */
  const supplied = (id: number) => {
    if (!availability) return true;
    const owning = owningOf(cards.get(id) as RankCard, availability, standIns);
    return owning.owned !== null && !owning.conflicts && !shown.has(owning.summary.id);
  };
  /** Whether a placement costs money: every card without a collection, and those the collection doesn't supply. */
  const bought = (id: number) => !fromCollection || !supplied(id);
  /** Whether the budget lets a card in now, against the card cap and the money left. */
  const affordable = (id: number, free?: boolean, anyShare = false) => {
    if (!budgeted) return true;
    const card = cards.get(id);
    if (!card) return false;
    const supply = free ?? !bought(id);
    if (withinBudget(card.summary, supply, card.isBasicLand, effectiveCapUsd({ cardCapUsd: cardCap, spendLeftUsd: spendLeft })))
      return free === true || leavesEnough([id], anyShare);
    // Under the card cap, so it was the money left that kept it out.
    if (purse && withinBudget(card.summary, false, false, cardCap ?? Number.POSITIVE_INFINITY)) purse.short = true;
    return false;
  };

  /** What placing a card takes from the spend: nothing for one the collection supplies. */
  const costOf = (id: number) => (bought(id) ? (cards.get(id)?.summary.price?.usd ?? 0) : 0);
  /**
   * The cards that could still fill a slot whatever else goes in, lowest cost first, spells and nonbasic lands apart. Those
   * a bracket limit may refuse later (Game Changers, extra turns, combo pieces, spells over the power ceiling) can't be
   * counted on, so they stay out.
   */
  interface Filler {
    id: number;
    usd: number;
  }
  let fillersFor: { key: string; spells: readonly Filler[]; lands: readonly Filler[] } | null = null;
  const fillers = () => {
    const key = `${deck.length}:${shown.size}`;
    if (fillersFor?.key === key) return fillersFor;
    const cap = cardCap ?? Number.POSITIVE_INFINITY;
    const list = [...new Set([...pool, ...openPool])]
      .filter((id) => {
        const card = cards.get(id);
        if (!card || !card.legal || card.isBasicLand || (card.colorIdentity & ~mask) !== 0) return false;
        if (held(id) || shown.has(id) || excluded.has(id) || !withinBudget(card.summary, !bought(id), false, cap)) return false;
        if (isGameChanger(id) || bracketFacts.cards.extraTurns.has(id)) return false;
        if (power && !isLand(id) && power.rate(id) >= power.ceiling) return false;
        return !(combosByCard.get(id) ?? []).some((c) => overBracket(c, bracket, rules) || unrelatedLoop(c));
      })
      .map((id): Filler => ({ id, usd: costOf(id) }))
      .sort((a, b) => a.usd - b.usd);
    fillersFor = { key, spells: list.filter((f) => !isLand(f.id)), lands: list.filter((f) => isLand(f.id)) };
    return fillersFor;
  };
  /** How many of the open spell slots, then nonbasic land slots, `money` fills at the lowest prices, without `taken`. */
  const fillable = (open: { spells: number; lands: number }, money: number, landShare: number, taken: readonly number[] = []) => {
    let left = money + MONEY_ROUNDING;
    /** The most any one of them costs. */
    let dearest = 0;
    const fill = (list: readonly Filler[], room: number) => {
      let count = 0;
      for (const { id, usd } of list) {
        if (count >= room || usd > left) break;
        if (taken.includes(id)) continue;
        left -= usd;
        dearest = Math.max(dearest, usd);
        count++;
      }
      return count;
    };
    const { spells, lands } = fillers();
    return {
      spells: fill(spells, open.spells),
      lands: fill(
        lands.filter((f) => f.usd <= landShare),
        open.lands,
      ),
      // Read last: filling the slots above sets it.
      dearest,
    };
  };
  /**
   * Whether the deck can still be finished once these are paid for: a budget is for a whole deck, so no purchase may take
   * the money the open slots need. Spells come first: a land slot falls back to a basic, a spell slot to nothing. A
   * budget too small for a whole deck fills as many slots as it can.
   */
  const leavesEnough = (ids: readonly number[], anyShare = false) => {
    if (spendLeft === undefined) return true;
    const cost = ids.reduce((sum, id) => sum + costOf(id), 0);
    if (cost === 0) return true;
    const lands = ids.filter(isLand).length;
    const spells = ids.length - lands;
    const room = slots - deck.length;
    const open = {
      spells: Math.max(0, Math.min(nonlandSlots - nonlandCount(), room)),
      lands: Math.max(0, Math.min(landTarget - basicTarget - landCount(), room)),
    };
    // Money is held only for lands at or under an even share of it: a dearer one's slot is better left to a basic.
    const share = spendLeft / Math.max(1, open.spells + open.lands);
    const now = fillable(open, spendLeft, share);
    const after = fillable({ spells: open.spells - spells, lands: open.lands - lands }, spendLeft - cost, share, ids);
    // Never under what the lowest-cost way to finish the deck pays for a card: that would buy nothing at all.
    const most = purse && !anyShare ? Math.max(share * purse.fairShares, now.dearest) : Number.POSITIVE_INFINITY;
    const dear = cost / ids.length > most + MONEY_ROUNDING;
    const finishes = spells + after.spells - now.spells;
    // A card every deck runs is worth a nonbasic land's slot, which a basic fills; never a spell's.
    const kept = !dear && (finishes === 0 ? anyShare || lands + after.lands >= now.lands : finishes > 0);
    if (!kept && purse) purse.short = true;
    return kept;
  };

  /**
   * How many lines a card would push above the top of their band: its roles (a cycling land draws cards too), and for a
   * nonland its card type and its curve bar.
   */
  const bandCounts: BandCounts = { roles: roleCounts, types: typeCounts, curveAt: (bar) => curveCounts.get(curveBucket(bar)) ?? 0 };
  const bandTargets: BandTargets = { roles: roleTargetOf, types: typeTargets, curve: curveBars };
  const bandsBroken = (id: number) => {
    const card = cards.get(id);
    return card ? cardBandsBroken(card.summary, roles.get(id) ?? [], bandCounts, bandTargets) : 0;
  };

  /**
   * How a phase chooses: only cards passing `only`; inside every band first, and with `anyBand`, when none is, the card
   * breaking the fewest bands.
   */
  interface PhaseRule {
    only?: (id: number) => boolean;
    anyBand: boolean;
    /** The value fill: by score above the floor per dollar, priced cards only. */
    byValue?: boolean;
  }
  // Prefer staying in the requested group. While below it, a card at the target rate
  // reduces the deficit in the mean. Keep the normal ranking within each set.
  const supportsTarget = (id: number) => {
    const limit = power;
    if (!limit?.target || isLand(id)) return false;
    const rate = limit.rate(id);
    return rate >= limit.target || competitiveTotal + rate >= (countedSpells + 1) * limit.target;
  };
  // Within the target, prefer cards played in tournaments by this commander.
  // Shrink small samples toward the color-legal tournament rate.
  const tournamentRate = (id: number) => {
    const prior = power?.rate(id) ?? 0;
    const count = corpus.bandDeckCounts?.[CEDH_BAND_INDEX] ?? 0;
    return count ? shrunkInclusion(rates.get(id)?.bandDecksWith?.[CEDH_BAND_INDEX] ?? 0, count, prior, corpus.settings.shrinkAlpha) : prior;
  };
  type Pick = { id: number; key: number; broken: number; scored: ReturnType<typeof marginal> };
  /** Tournament pace in tournament play, then band fit, power target, score and stable tie breaks. */
  const ahead = (best: Pick | null, id: number, key: number, broken: number, scored: Pick['scored']) => {
    if (!best) return true;
    const limit = power;
    if (tournament && limit?.target && !isLand(id) && !isLand(best.id)) {
      // Until on pace for the tournament group, prefer demonstrated play
      // within each role. Once on pace prefer this commander's tournament picks.
      const needed = limit.target * (countedSpells + 1) - competitiveTotal;
      const gain = (x: number) => Math.min(needed, limit.rate(x));
      if (gain(id) !== gain(best.id)) return gain(id) > gain(best.id);
      if (corpus.bandDeckCounts?.[CEDH_BAND_INDEX] && tournamentRate(id) !== tournamentRate(best.id))
        return tournamentRate(id) > tournamentRate(best.id);
    }
    if (broken !== best.broken) return broken < best.broken;
    if (chasesPower && power?.target && supportsTarget(id) !== supportsTarget(best.id)) return supportsTarget(id);
    if (key !== best.key) return key > best.key;
    const name = cards.get(id)?.summary.name ?? '';
    return (byStaple(scored.score, best.scored.score) || name.localeCompare(cards.get(best.id)?.summary.name ?? '') || id - best.id) < 0;
  };

  /** The candidates a phase may take: known cards passing its rule, once each. */
  const liveFor = (candidates: readonly number[], rule: PhaseRule) =>
    [...new Set(candidates)].filter((id) => cards.has(id) && (rule.only?.(id) ?? true));
  /** The card a phase would take next: null when none is allowed, or the best one scores under `stopBelow`. */
  const nextPick = (live: readonly number[], stopBelow: number | null, rule: PhaseRule): Pick | null => {
    let best: Pick | null = null;
    const shortfalls = roleShortfalls(roleCounts, targets);
    for (const id of live) {
      if (!allowed(id) || !affordable(id)) continue;
      const scored = marginal(id, tracker?.of(id) ?? null, shortfalls, curveCounts);
      let key = scored.score.total;
      if (rule.byValue) {
        const usd = cards.get(id)?.summary.price?.usd;
        if (usd === undefined || scored.score.total <= floor) continue;
        key = (scored.score.total - floor) / Math.max(usd, scoring.collection.priceFloorUsd);
      }
      const broken = bandsBroken(id);
      if (broken > 0 && !rule.anyBand) continue;
      if (ahead(best, id, key, broken, scored)) best = { id, key, broken, scored };
    }
    return best && (stopBelow === null || best.scored.score.total >= stopBelow) ? best : null;
  };

  /**
   * One greedy phase: while `room()` allows, the best allowed candidate by m(c | deck) (by score above the floor per
   * dollar for the value fill), stopping under `stopBelow`. Cards that keep every line inside its band come first.
   */
  const phase = (candidates: readonly number[], room: () => boolean, origin: BuildOrigin, stopBelow: number | null, rule: PhaseRule) => {
    const live = liveFor(candidates, rule);
    while (room()) {
      const best = nextPick(live, stopBelow, rule);
      if (!best) return;
      // Read before the card is shown: once shown, its own copy no longer counts as free.
      if (spendLeft !== undefined && bought(best.id)) spendLeft = round2(spendLeft - (cards.get(best.id)?.summary.price?.usd ?? 0));
      const suggestion = suggestionOf(best.id, best.scored);
      pickScores.set(best.id, suggestion);
      shown.add(suggestion.card.id);
      take(best.id, origin);
    }
  };

  const nonlandCount = () => deck.filter((id) => !isLand(id)).length;
  const landCount = () => deck.filter(isLand).length;
  const pool = input.poolIds.filter((id) => supplied(id));
  // Only nonbasic lands stop at the floor: a basic is a fine land, while an empty spell slot is a hole in the deck.
  const landStop = fromCollection ? floor : null;

  const nonlandRoom = () => nonlandCount() < nonlandSlots && deck.length < slots;
  const nonlandPool = pool.filter((id) => !isLand(id));
  // What the collection doesn't supply: the value fill's cards, and those for a line opened to buying.
  const openPool = fromCollection ? (input.fillIds ?? []).filter((id) => cards.has(id) && !supplied(id)) : [];
  const openNonland = openPool.filter((id) => !isLand(id));
  const openLands = openPool.filter(isLand);

  // The cards a unit (the win route or a combo) may be made of: the commanders, the kept cards and the picks that are
  // the named card itself, and the candidates the pool supplies, or the open pool for a line opened to buying.
  const type = (id: number) => cards.get(id)?.summary.typeLine ?? '';
  const exactCopy = (id: number) =>
    !availability ||
    pickScores.get(id)?.card.id === id ||
    (!inDeck.has(id) && cards.has(id) && owningOf(cards.get(id) as RankCard, availability, standIns).summary.id === id);
  const canBuy = (id: number) =>
    budgeted || (roles.get(id) ?? []).some(buys) || (!isLand(id) && (buys(statCardType(type(id)) ?? '') || buys(CURVE_LINE)));
  const unitPool = () =>
    new Set([
      ...commanders,
      ...deck.filter((id) => origins.get(id) === 'kept' || exactCopy(id)),
      ...pool.filter((id) => cards.has(id) && !held(id) && exactCopy(id)),
      ...openPool.filter((id) => !held(id) && canBuy(id) && exactCopy(id)),
    ]);
  /** m(c | deck) against the deck as it stands. */
  const unitScorer = () => {
    const shortfalls = roleShortfalls(roleCounts, targets);
    return (id: number) => marginal(id, tracker?.of(id) ?? null, shortfalls, curveCounts);
  };
  const mean = (ids: readonly number[], value: (id: number) => number) => ids.reduce((sum, id) => sum + value(id), 0) / ids.length;
  const synergy = (id: number) => (commanderSet.has(id) ? 1 : (rates.get(id)?.commanderRate?.synergy ?? 0));
  const isAligned = (pieces: readonly number[]) => pieces.some((id) => commanderSet.has(id)) || pieces.every((id) => synergy(id) > 0);
  // The commander's own pairs, ungated: which cards its decks run together.
  const ownPairs = input.affinity?.lifts.own;
  /**
   * Whether the commander's decks play a combo (owner, 2026-12-21): every two of its pieces other than the commander a
   * pair in the commander's own pair table, and with the commander a piece, every other piece with commander synergy
   * above 0. No pair data (no affinity input, or none for a commander under the pairs' minimum): no combo is.
   */
  const playedWithCommander = (pieces: readonly number[]) => {
    if (!ownPairs?.size) return false;
    const others = pieces.filter((id) => !commanderSet.has(id));
    if (others.length < pieces.length && !others.every((id) => synergy(id) > 0)) return false;
    return others.every((a, i) => others.slice(i + 1).every((b) => ownPairs.get(a)?.has(b) ?? false));
  };

  /** Units in the win route's order: tournament play by competitive play, else strategy, then outcome and quality. */
  const rankUnits = (units: readonly (WinPlan & { weight: number })[]) => {
    const score = unitScorer();
    return units
      .map((route) => {
        const { pieces } = route;
        const fit = mean(pieces, synergy);
        // A combo is aligned when the commander's decks play it (`playedWithCommander`).
        const aligned = route.kind === 'combo' ? playedWithCommander(pieces) : isAligned(pieces);
        const mv = mean(pieces, (id) => cards.get(id)?.summary.manaValue ?? 0);
        // A single ubiquitous mana rock should not carry an otherwise
        // unplayed line. The commander is fixed, so compare the other pieces.
        const competitive = Math.min(...pieces.map((id) => (commanderSet.has(id) ? 1 : tournamentRate(id))));
        const quality = mean(pieces, (id) => (commanderSet.has(id) ? 1 : score(id).score.total));
        return {
          route,
          aligned,
          fit,
          mana: mv * pieces.length,
          competitive,
          quality,
          toFind: pieces.filter((id) => !commanderSet.has(id)).length,
        };
      })
      .sort((a, b) => {
        const efficient = a.toFind - b.toFind || a.mana - b.mana;
        const outcome = b.route.weight - a.route.weight;
        if (tournament) return b.competitive - a.competitive || outcome || efficient || b.quality - a.quality;
        const usesCommander = (route: WinPlan) => route.pieces.some((id) => commanderSet.has(id));
        const commanders = Number(usesCommander(b.route)) - Number(usesCommander(a.route));
        const played = Number(b.aligned) - Number(a.aligned);
        const strategy =
          // A line the commander's decks don't play never comes before one they do, though the commander is a piece of it.
          (reaches ? played || commanders : commanders || played) ||
          // A finish the commander's decks don't play is no better than a combo they don't: at 4 the combo is the stronger.
          (a.aligned || (bracket === 4 && !reaches) ? 1 : -1) * (Number(a.route.kind === 'combo') - Number(b.route.kind === 'combo'));
        // What suits the commander comes before what costs least to assemble.
        const cost = reaches ? b.fit - a.fit || efficient : efficient || b.fit - a.fit;
        return strategy || (bracket === 4 ? cost : 0) || outcome || b.quality - a.quality;
      })
      .map(({ route }) => route);
  };

  /**
   * Places a unit's missing pieces together, or none of them (the win route's preflight, shared with the Combos step):
   * neither a rejected unit nor one of its pieces may consume a slot, a Game Changer, a category, an extra turn, part of
   * the budget or of the power ceiling, or complete a combo the bracket forbids. Whether it went in.
   */
  const placeUnit = (pieces: readonly number[]) => {
    const missing = pieces.filter((id) => !held(id)).sort((a, b) => (power?.rate(a) ?? 0) - (power?.rate(b) ?? 0));
    const lands = missing.filter(isLand).length;
    if (
      deck.length + missing.length > slots ||
      (lands && landCount() + lands > landTarget) ||
      (missing.length > lands && nonlandCount() + missing.length - lands > nonlandSlots)
    )
      return false;
    // Preflight the entire unit. A stand-in with another id cannot prove a named piece.
    if (!missing.every((id) => allowed(id, true) && affordable(id))) return false;
    if (
      gameChangers + missing.filter(isGameChanger).length > gcLimit ||
      !categoryRoom(missing) ||
      extraTurns + missing.filter((id) => bracketFacts.cards.extraTurns.has(id)).length > turnLimit
    )
      return false;
    if (
      spendLeft !== undefined &&
      round2(missing.filter(bought).reduce((sum, id) => sum + (cards.get(id)?.summary.price?.usd ?? 0), 0)) > spendLeft
    )
      return false;
    if (!leavesEnough(missing)) return false;
    if (
      missing.some((id) =>
        combosByCard
          .get(id)
          ?.some(
            (c) =>
              (overBracket(c, bracket, rules) || unrelatedLoop(c)) && c.pieces.every((p) => held(p) || shown.has(p) || missing.includes(p)),
          ),
      )
    )
      return false;
    const limit = power;
    const spells = missing.filter((id) => !isLand(id));
    if (limit && spells.length) {
      const next = (competitiveTotal + spells.reduce((sum, id) => sum + limit.rate(id), 0)) / (countedSpells + spells.length);
      if (!withinPower(countedSpells ? competitiveTotal / countedSpells : 0, next, limit.ceiling)) return false;
    }
    const score = unitScorer();
    for (const id of missing) {
      const purchase = fromCollection && !supplied(id);
      if (spendLeft !== undefined && bought(id)) spendLeft = round2(spendLeft - (cards.get(id)?.summary.price?.usd ?? 0));
      pickScores.set(id, suggestionOf(id, score(id)));
      shown.add(id);
      take(id, purchase ? 'fill' : 'pick');
    }
    return true;
  };

  /**
   * The creatures the deck is headed for (T130): Deck stats' creature target, capped by the creatures a unit may use
   * that the deck holds or may still take, lowest price first within the money left; 0 with no target.
   */
  const projectedCreatures = (eligible: ReadonlySet<number>) => {
    const target = typeTargets.get(CREATURE_TYPE) ?? 0;
    if (!target) return 0;
    const cost = (id: number) => (bought(id) ? (cards.get(id)?.summary.price?.usd ?? 0) : 0);
    const creatures = [...eligible].filter((id) => isCreatureLine(type(id)));
    let count = creatures.filter(held).length;
    let money = spendLeft;
    const open = creatures.filter((id) => !held(id) && allowed(id, true) && affordable(id)).sort((a, b) => cost(a) - cost(b));
    for (const id of open) {
      if (money !== undefined) {
        if (cost(id) > money) break;
        money = round2(money - cost(id));
      }
      count++;
    }
    return Math.min(target, count);
  };

  /**
   * Reserves the best win route that fits, as a unit. `projected` reads the board the deck is headed for (T130): the
   * projected creatures count toward a wide board, and a death drain without a token engine held takes the best one
   * that may go in as a third piece. A board too narrow for a combat or drain finish reserves nothing yet: the route
   * waits for the role quotas, as it did before T130. Without it the board is what the deck holds. Whether it ran.
   */
  const reserveRoute = (projected: boolean) => {
    const eligible = unitPool();
    const creatures = projected ? projectedCreatures(eligible) : 0;
    if (projected && creatures < (rules.winRoutes?.wideBoardCreatures ?? Infinity)) return false;
    const score = unitScorer();
    const byScore = (a: number, b: number) =>
      score(b).score.total - score(a).score.total ||
      (cards.get(a)?.summary.name ?? '').localeCompare(cards.get(b)?.summary.name ?? '') ||
      a - b;
    const routes = rankUnits(
      winRoutes(
        bracketFacts,
        checkable.filter(
          (c) => !overBracket(c, bracket, rules) && c.pieces.every((id) => eligible.has(id)) && (reaches || playedWithCommander(c.pieces)),
        ),
        [...eligible],
        type,
        scoring.combos,
        held,
        projected
          ? {
              creatures,
              engine: (candidates) => candidates.filter((id) => allowed(id, true) && affordable(id)).sort(byScore)[0],
            }
          : undefined,
      ),
    );
    winPlan = {
      kind: 'none',
      pieces: [],
      reason: routes.length
        ? 'No supported route fit the remaining slots, spending and bracket limits'
        : 'No supported finisher or complete combo with a payoff identified in the candidate pool',
    };
    const route = routes.find((r) => placeUnit(r.pieces));
    if (route) winPlan = { kind: route.kind, pieces: route.pieces, reason: route.reason };
    return true;
  };

  /**
   * The Combos step (T130): up to `build.extraCombos` complete combos beyond the win route, each a unit through the
   * route's preflight: every piece one a unit may use, within the bracket, played with the commander
   * (`playedWithCommander`), making a win route itself or feeding the reserved finish, best first as the route ranks
   * them. At 4 a loop unrelated to a combat or drain finish stays out.
   */
  const placeCombos = () => {
    const cap = scoring.build.extraCombos ?? 0;
    if (cap === 0) return;
    const eligible = unitPool();
    const candidates = checkable.filter(
      (c) =>
        !overBracket(c, bracket, rules) &&
        !unrelatedLoop(c) &&
        c.pieces.every((id) => eligible.has(id)) &&
        !c.pieces.every(held) &&
        playedWithCommander(c.pieces),
    );
    let placed = 0;
    for (const unit of rankUnits(comboUnits(bracketFacts, candidates, [...eligible], type, scoring.combos, held, winPlan?.kind))) {
      if (placed >= cap) break;
      // A unit completed by an earlier one costs nothing and doesn't count.
      if (unit.pieces.every(held)) continue;
      if (placeUnit(unit.pieces)) placed++;
    }
  };

  const makesColoursOnly = (id: number) => {
    const mana = cards.get(id)?.summary.producedMana;
    return mana !== undefined && mana !== null && mana !== '' && !mana.includes(COLOURLESS);
  };

  /** Puts one card in, scored as it joins, and pays for it when it is bought. */
  const place = (id: number, origin: BuildOrigin) => {
    // Read before the card is shown: once shown, its own copy no longer counts as free.
    if (spendLeft !== undefined && bought(id)) spendLeft = round2(spendLeft - (cards.get(id)?.summary.price?.usd ?? 0));
    const suggestion = suggestionOf(id, marginal(id, tracker?.of(id) ?? null, roleShortfalls(roleCounts, targets), curveCounts));
    pickScores.set(id, suggestion);
    shown.add(suggestion.card.id);
    take(id, origin);
  };

  /** The deck stats lines a spell counts on, as indices into their targets: roles, its card type, its curve bar. */
  const reachLines: { key: string; target: number }[] = [
    ...targets.map((t) => ({ key: `role:${t.roleId}`, target: t.target })),
    ...[...typeTargets].map(([line, target]) => ({ key: `type:${line}`, target })),
    ...(curveBars ?? []).map((target, bar) => ({ key: `curve:${curveBucket(bar)}`, target })),
  ];
  const lineIndex = new Map(reachLines.map(({ key }, i) => [key, i]));
  const linesOf = (id: number): number[] => {
    const summary = cards.get(id)?.summary;
    const keys = (roles.get(id) ?? []).map((role) => `role:${role}`);
    if (summary && !isLand(id)) keys.push(`type:${statCardType(summary.typeLine) ?? ''}`, `curve:${curveBucket(summary.manaValue)}`);
    return keys.flatMap((key) => lineIndex.get(key) ?? []);
  };
  /**
   * What a deck of these cards reads as: the rules, and its power where the request has it. A two-card combo reads as 4
   * whatever it does, but one Spellbook lists no result for does nothing by itself: such a combo can put a deck over the
   * bracket asked, and never up to it.
   */
  const readsAs = (ids: readonly number[]): RecContext['bracket'] => {
    const all = [...commanders, ...ids];
    const has = new Set(all);
    const complete = checkable.filter((c) => c.pieces.every((id) => has.has(id)));
    const spells = ids.filter((id) => !(bracketFacts.catalog?.get(id)?.land ?? isLand(id)));
    const group = power?.cuts ? powerBracket(competitiveShare(spells, power.rate), power.cuts) : null;
    const reading = (combos: readonly ComboFacts[]) =>
      estimateBracket({ ...bracketSignals(all, isGameChanger, bracketFacts.cards, combos, rules), powerBracket: group }, rules);
    const read = reading(complete);
    return read > bracket ? read : reading(complete.filter((c) => c.results.length > 0));
  };
  const reachAsked = (): ChosenSpells | null => {
    const cardOf = (id: number) => pickScores.get(id)?.card.id ?? id;
    // Without power data nothing calls a deck under its bracket (`underBracket`), so nothing is changed.
    if (!power?.cuts || readsAs(deck.map(cardOf)) >= bracket) return null;
    const shortfalls = roleShortfalls(roleCounts, targets);
    const reachCard = (id: number, score: number, usd: number): ReachCard => ({
      id,
      score,
      usd,
      lines: linesOf(id),
      rate: power && !isLand(id) ? power.rate(id) : 0,
      land: isLand(id),
    });
    const priceOf = (id: number) => cards.get(id)?.summary.price?.usd ?? 0;
    // Each pick against the rest of the deck, as cuts measure a card: m(c | deck − c).
    const without = (id: number) => {
      const counts = new Map(roleCounts);
      for (const role of roles.get(id) ?? []) counts.set(role, (counts.get(role) ?? 1) - 1);
      const affinity = pairs ? deckAffinity(id, deck, pairs.lifts, pairs.weights, scoring.affinity) : null;
      return marginal(id, affinity, roleShortfalls(counts, targets), curveCounts).score.total;
    };
    const spells = deck.filter((id) => origins.get(id) !== 'kept' && !isLand(id) && !everyDeck.includes(id));
    // A twin standing in for a card reads as itself, which only the first pass knows: it stays where it is.
    const removable = spells
      .filter((id) => cardOf(id) === id)
      // Without a collection every pick was paid for; with one, those that fill what it lacks.
      .map((id) => reachCard(id, without(id), !fromCollection || origins.get(id) === 'fill' ? priceOf(id) : 0));
    const going = new Set(removable.map((card) => card.id));
    const fixed = deck.filter((id) => !going.has(id)).map((id) => reachCard(cardOf(id), 0, 0));
    const candidates = new Map<number, ReachCard>();
    for (const id of unitPool()) {
      const card = cards.get(id);
      if (!card || held(id) || shown.has(id) || excluded.has(id) || isLand(id) || card.isBasicLand || !card.legal) continue;
      if ((card.colorIdentity & ~mask) !== 0 || (isGameChanger(id) && gcLimit === 0)) continue;
      // Held to the card cap alone: what the change costs in all, less what the cards it takes out give back, is checked there.
      if (budgeted && !withinBudget(card.summary, !bought(id), false, cardCap ?? Number.POSITIVE_INFINITY)) continue;
      candidates.set(
        id,
        reachCard(id, marginal(id, tracker?.of(id) ?? null, shortfalls, curveCounts).score.total, bought(id) ? priceOf(id) : 0),
      );
    }
    // Combos that read as the bracket asked: those that win by themselves first, then those the commander's decks play,
    // then the best cards.
    const creatures = deck.filter((id) => isCreatureLine(type(id)));
    const value = (id: number) => candidates.get(id)?.score ?? 0;
    const combos = checkable
      .filter((c) => comboMinBracket(c, rules) === bracket && !overBracket(c, bracket, rules) && !c.notableSetup && c.results.length > 0)
      .filter((c) => c.pieces.some((id) => !held(id)) && c.pieces.every((id) => held(id) || candidates.has(id)))
      .map((c) => {
        const missing = c.pieces.filter((id) => !held(id));
        return {
          pieces: c.pieces.filter((id) => !commanderSet.has(id)),
          wins: comboWinRoute(c, rules, scoring.combos, (id) => isCreatureLine(type(id)), creatures) !== null,
          played: playedWithCommander(c.pieces),
          value: mean(missing, value),
          combo: c,
        };
      })
      .sort(
        (a, b) =>
          Number(b.wins) - Number(a.wins) ||
          Number(b.played) - Number(a.played) ||
          b.value - a.value ||
          a.combo.variantId.localeCompare(b.combo.variantId),
      );
    /** The first count a lower bracket forbids: that many of a limited card reads as the bracket asked. */
    const limit = (is: (id: number) => boolean, below: number, count: number): Limit | null =>
      Number.isFinite(below) ? { is, needed: below + 1 - count } : null;
    const lower = (bracket - 1) as RecContext['bracket'];
    const change = reachBracket({
      asked: bracket,
      removable,
      fixed,
      candidates,
      targets: reachLines.map(({ target }) => target),
      open: Math.max(0, Math.min(nonlandSlots - nonlandCount(), slots - deck.length)),
      spend: spendLeft,
      combos,
      limits: {
        gameChangers: limit(isGameChanger, gameChangerLimit(lower, rules), gameChangers),
        extraTurns: limit((id) => bracketFacts.cards.extraTurns.has(id), extraTurnLimit(lower, rules), extraTurns),
      },
      read: readsAs,
      power: power?.target ? { target: power.target, ceiling: power.ceiling } : null,
    });
    if (!change) return null;
    const cut = new Set(change.cut);
    const comes = new Set(change.add);
    const added = combos.find(
      (c) =>
        change.by === 'combo' &&
        c.pieces.every((id) => comes.has(id) || (inDeck.has(id) && !cut.has(id))) &&
        c.pieces.some((id) => comes.has(id)),
    );
    const route = added ? comboWinRoute(added.combo, rules, scoring.combos, (id) => isCreatureLine(type(id)), creatures) : null;
    // The way the deck wins, unless a piece of it went: then the combo that came, when it wins, or none.
    const kept = winPlan?.pieces.every((id) => !cut.has(id)) ? winPlan : undefined;
    return {
      spells: [
        ...spells.filter((id) => !cut.has(id)).map((id) => ({ id, origin: origins.get(id) ?? 'pick' })),
        ...change.add.map((id): ChosenSpells['spells'][number] => ({ id, origin: fromCollection && !supplied(id) ? 'fill' : 'pick' })),
      ],
      winPlan: route ? { kind: route.kind, pieces: route.pieces, reason: route.reason } : kept,
      by: change.by,
    };
  };

  // The cards every deck runs, before anything else: each goes in when the build may place it and pay for it, whatever share
  // of the money it takes, so long as the deck can still be finished. One that only
  // makes the commander's colours is nothing to a commander without any.
  for (const id of everyDeck) {
    const room = isLand(id) ? landCount() < landTarget : nonlandCount() < nonlandSlots;
    if (!room || deck.length >= slots) continue;
    if (
      held(id) ||
      shown.has(id) ||
      (mask === 0 && makesColoursOnly(id)) ||
      !unitPool().has(id) ||
      !allowed(id) ||
      !affordable(id, undefined, true)
    )
      continue;
    place(id, fromCollection && !supplied(id) ? 'fill' : 'pick');
  }

  // A second pass: the spells the first one settled on, each scored as it joins. They fill the spell slots, so the steps
  // below find no room (or fill what the collection left open) and the lands are laid for this deck.
  for (const { id, origin } of chosen?.spells ?? []) {
    if (!held(id) && !shown.has(id) && cards.has(id)) place(id, origin);
  }

  // Power first (T130): at bracket 3 and up the win route, reading the board the deck is headed for; then the bracket's
  // Game Changers, best first above the quality floor, the route's own counted first; then complete combos up to the cap.
  // All go in before roles, card types and the curve, so those fills can't crowd them out. Only
  // reaching the bracket (`reachAsked`) takes a pick out again, and they count toward every line after them. A board too narrow for a finish leaves the route, and the
  // combos after it, to wait for the role quotas, as before T130.
  let routeFirst = false;
  if (bracket >= 3) {
    routeFirst = reserveRoute(true);
    phase(nonlandPool, nonlandRoom, 'pick', floor, { only: isGameChanger, anyBand: true });
    if (routeFirst) placeCombos();
  }

  // Role quotas, the role furthest under its target first; a role nothing left can fill is done.
  const quota = (t: RoleTarget) => (input.roleFill === 'lowEdge' ? Math.ceil(lowerEdge(t.target)) : Math.round(t.target));
  const done = new Set<string>();
  for (;;) {
    const filled = (t: RoleTarget) => (roleCounts.get(t.roleId) ?? 0) / t.target;
    const short = targets
      .filter((t) => t.target > 0 && !done.has(t.roleId) && (roleCounts.get(t.roleId) ?? 0) < quota(t))
      .sort((a, b) => filled(a) - filled(b) || a.roleId.localeCompare(b.roleId));
    const role = short[0];
    if (!role || !nonlandRoom()) break;
    const before = deck.length;
    const once = () => nonlandRoom() && deck.length === before;
    // A role matters more than a card type's band: an over-band card still fills it when nothing else can.
    const rule: PhaseRule = { only: (id) => (roles.get(id) ?? []).includes(role.roleId), anyBand: true };
    phase(nonlandPool, once, 'pick', null, rule);
    // A role opened to buying goes on from unowned cards once the collection has no more.
    if (deck.length === before && buys(role.roleId)) phase(openNonland, once, 'fill', null, rule);
    if (deck.length === before) done.add(role.roleId);
  }
  // Nothing reserved first: once more on the board the roles made, so no build loses a route it reserved before (T130);
  // the combos that waited for the route follow it.
  if (bracket >= 3 && (!winPlan || winPlan.kind === 'none')) reserveRoute(false);
  if (bracket >= 3 && !routeFirst) placeCombos();

  // Card types up to the low edge of their bands, without pushing anything over its own.
  for (const [type, target] of typeTargets) {
    const aim = Math.ceil(lowerEdge(target));
    const room = () => nonlandRoom() && (typeCounts.get(type) ?? 0) < aim;
    const rule: PhaseRule = { only: (id) => statCardType(cards.get(id)?.summary.typeLine ?? '') === type, anyBand: false };
    phase(nonlandPool, room, 'pick', null, rule);
    if (buys(type)) phase(openNonland, room, 'fill', null, rule);
  }
  // Curve bars up to the low edge of theirs, the same way.
  (curveBars ?? []).forEach((target, bar) => {
    const bucket = curveBucket(bar);
    const aim = Math.ceil(lowerEdge(target));
    const room = () => nonlandRoom() && (curveCounts.get(bucket) ?? 0) < aim;
    const rule: PhaseRule = { only: (id) => curveBucket(cards.get(id)?.summary.manaValue ?? -1) === bucket, anyBand: false };
    phase(nonlandPool, room, 'pick', null, rule);
    if (buys(CURVE_LINE)) phase(openNonland, room, 'fill', null, rule);
  });
  phase(nonlandPool, nonlandRoom, 'pick', null, { anyBand: true });
  // A budget is for a whole deck: what the collection can't fill is bought, whatever line it is on.
  if (budgeted && fromCollection) phase(openNonland, nonlandRoom, 'fill', null, { anyBand: true });
  if (fill === 'value' && fromCollection) phase(openNonland, nonlandRoom, 'fill', null, { anyBand: true, byValue: true });

  // The spells as picked read under the bracket asked: change them for ones that reach it, when the player's cards and
  // budget hold any (`reach.ts`), and lay the lands for that deck. A deck already there is left exactly as it is.
  if (chosen) {
    if (chosen.winPlan) winPlan = chosen.winPlan;
  } else if (reaches && bracket > GROUP_WITHOUT_FLOOR && bracket < CEDH_BRACKET) {
    const settled = reachAsked();
    const landed = settled && build(input, settled, purse);
    // The second pass may fill what the first left open, so only the finished deck says whether it landed.
    if (landed && landed.estimatedBracket === bracket) return landed;
  }

  // The mana base: each colour's source target is its hardest card's Karsten number, capped for the colour count.
  const deckColours = manaLetters(COLOURS.filter((_, i) => (mask & (1 << i)) !== 0));
  const manaCard = (id: number): ManaCard | null => (cards.get(id)?.summary as ManaCard | undefined) ?? null;
  const commanderMana = commanders.flatMap((id) => manaCard(id) ?? []);
  const mainEntries = (extra: readonly ManaEntry[] = []): ManaEntry[] => [
    ...deck.flatMap((id) => {
      const card = manaCard(id);
      return card ? [{ card, quantity: 1 }] : [];
    }),
    ...extra,
  ];
  const needs = colourNeeds(mainEntries(), commanderMana, deckColours, colourCap);
  /** Each colour's sources short of its target, with `extra` (basics so far) in the deck. */
  const deficits = (extra: readonly ManaEntry[] = []) => colourDeficits(needs, mainEntries(extra), deckColours);
  /** How many of the colours still short of their targets a land makes (or finds). */
  const shortColoursMade = (id: number, short: ReadonlyMap<string, number>) => {
    const card = manaCard(id);
    return card === null ? 0 : cardShortColoursMade(card, needs, short, deckColours);
  };

  // Basic lands make up the land count, by the source targets and the mana symbols of the spells and the commanders
  // (every nonland card is picked by now).
  const symbols = new Map<string, number>();
  for (const id of [...commanders, ...deck]) {
    if (isLand(id)) continue;
    for (const [colour, n] of manaSymbols(cards.get(id)?.summary.manaCost ?? '')) symbols.set(colour, (symbols.get(colour) ?? 0) + n);
  }
  const colourOrder = (c: string) => COLOURS.indexOf(c as (typeof COLOURS)[number]);
  const basicEntries = (counts: ReadonlyMap<BasicColour, number>) =>
    [...counts].flatMap(([colour, quantity]): ManaEntry[] => {
      const card = input.basics.get(colour);
      return card && quantity > 0 ? [{ card: card.summary as ManaCard, quantity }] : [];
    });
  /** Each basic to the colour furthest under its source target, the rest by the mana symbols. */
  const placeByTargets = (count: number): Map<BasicColour, number> => {
    const toDeficit = new Map<BasicColour, number>();
    let unplaced = count;
    while (unplaced > 0) {
      const short = deficits(basicEntries(toDeficit));
      const worst = needs
        .filter((n) => input.basics.has(n.colour as BasicColour) && (short.get(n.colour) ?? 0) > 0)
        .sort((a, b) => (short.get(b.colour) ?? 0) - (short.get(a.colour) ?? 0) || colourOrder(a.colour) - colourOrder(b.colour))[0];
      if (!worst) break;
      const colour = worst.colour as BasicColour;
      toDeficit.set(colour, (toDeficit.get(colour) ?? 0) + 1);
      unplaced--;
    }
    const placed = new Map(toDeficit);
    for (const [colour, n] of splitBasics(unplaced, mask, symbols)) placed.set(colour, (placed.get(colour) ?? 0) + n);
    return placed;
  };
  const castBy = (split: ReadonlyMap<BasicColour, number>) => castOnCurve(mainEntries(basicEntries(split)), commanderMana, deckColours);
  /**
   * The split by targets, then, while a colour is still short, one basic at a time moves into a short colour as long
   * as that makes the deck's cards easier to cast on curve. Targets no split can meet are each set by one card, and
   * evening them out would give that card the lands of the many. A colour at its target takes no more, so Fix has no
   * basic to trade back, and no move takes a commander under its own target, or further under it: each is there to
   * cast every game.
   */
  const placeBasics = (count: number): Map<BasicColour, number> => {
    let placed = placeByTargets(count);
    if (placed.size === 0 || deckColours.length < 2) return placed;
    let cast = castBy(placed);
    for (;;) {
      const short = deficits(basicEntries(placed));
      const into = needs.map((n) => n.colour as BasicColour).filter((c) => input.basics.has(c) && (short.get(c) ?? 0) > 0);
      let better: { split: Map<BasicColour, number>; cast: CastOnCurve } | null = null;
      for (const to of into) {
        for (const [from, held] of placed) {
          if (to === from || held === 0) continue;
          const split = new Map(placed).set(from, held - 1).set(to, (placed.get(to) ?? 0) + 1);
          const moved = castBy(split);
          if (moved.commanders.some((share, i) => share < cast.commanders[i]!)) continue;
          if (moved.mean > (better?.cast ?? cast).mean + CAST_MEAN_STEP) better = { split, cast: moved };
        }
      }
      if (better === null) return placed;
      placed = better.split;
      cast = better.cast;
    }
  };
  /** The land slots basics would take if no more nonbasic land went in. */
  const basicSlots = () => Math.max(0, Math.min(landTarget - landCount(), slots - deck.length));
  /**
   * The mana base if basics took every land slot left: the colours still short of their sources, and whether the
   * basics would sit over their band. Fix reads the same two lines, so a build that stops here leaves it a move.
   */
  const withBasicsOnly = () => {
    const placed = placeBasics(basicSlots());
    const total = [...placed.values()].reduce((sum, n) => sum + n, 0);
    return { short: deficits(basicEntries(placed)), basicsOver: total > upperEdge(basicTarget) };
  };

  // Nonbasic lands: while a colour is short, the best land that helps it; then the best land that can enter untapped.
  // A land that would push a role over its band (a cycling land once card draw is full) leaves its slot to a basic. A colour opened to buying
  // takes an unowned land that makes it once no owned one does, and 'basicLands' opened to buying takes unowned lands
  // above the floor rather than leave their slots to basics.
  // Lands by how they enter (T144, T163): the best scoring goes in first, and one that may enter tapped counts as
  // untapped, since how often it does is part of why players run it. One that always enters tapped has to be worth the
  // turn: it competes only while it makes more of the short colours than the best land that can enter untapped, up to
  // what the commander's decks run (`tappedCap`). Otherwise it goes in only while no candidate that can enter untapped, over
  // the floor, makes any short colour, and never where none is short.
  /** A land that always enters tapped. Lands only: the served set also names spells with a tapped land on their back. */
  const alwaysTapped = (id: number) => isLand(id) && (input.landEntry?.tapped.has(id) ?? false);
  /**
   * About how many always-tapped lands the commander's decks run: the play rates of those among the candidates served
   * (both pools, so a collection's own lands too, whatever is affordable) and those the deck holds, summed. Lands played
   * too little to be served are missing, so it reads a little under the decks' true average. The rates are the ones lands
   * are scored on: the commander's as its decks earn a share, the colours' for the rest. A card with no rate adds nothing.
   */
  const tappedCap = Math.round(
    [...new Set([...input.poolIds, ...(input.fillIds ?? []), ...deck])].filter(alwaysTapped).reduce((sum, id) => {
      const r = blendPlayRates(cards.get(id), rates.get(id), corpus, askedBandOf(bracket, context.competitive), scoring);
      if (!r) return sum;
      const share = r.commanderRate ? commanderShare(r.commanderDeckCount, corpus.settings) : 0;
      return sum + share * (r.commanderRate?.inclusion ?? 0) + (1 - share) * r.baseline;
    }, 0),
  );
  /** Takes the best land; with `short`, the best one that makes a colour in it, which is what lets always-tapped lands in. */
  const landPhase = (
    candidates: readonly number[],
    room: () => boolean,
    origin: BuildOrigin,
    stopBelow: number | null,
    short?: ReadonlyMap<string, number>,
  ) => {
    const untapped = (id: number) => !alwaysTapped(id);
    if (!short) return phase(candidates, room, origin, stopBelow, { only: untapped, anyBand: false });
    const made = (id: number) => shortColoursMade(id, short);
    const forColour = (enters: (id: number) => boolean): PhaseRule => ({ only: (id) => made(id) > 0 && enters(id), anyBand: false });
    const rule = forColour(untapped);
    // The land Build would take instead. One under the floor is none: Build wouldn't take it.
    const instead = nextPick(liveFor(candidates, rule), stopBelow, rule);
    if (!instead) return phase(candidates, room, origin, stopBelow, forColour(alwaysTapped));
    const toBeat = made(instead.id);
    const underCap = deck.filter(alwaysTapped).length < tappedCap;
    phase(
      candidates,
      room,
      origin,
      stopBelow,
      forColour((id) => untapped(id) || (underCap && made(id) > toBeat)),
    );
  };
  const landPool = pool.filter(isLand);
  const landRoom = () => landCount() < landTarget - basicTarget && deck.length < slots;
  while (landRoom()) {
    const short = deficits();
    const before = deck.length;
    const once = () => landRoom() && deck.length === before;
    if ([...short.values()].some((d) => d > 0)) {
      landPhase(landPool, once, 'pick', landStop, short);
      const toBuy = new Map([...short].filter(([colour, d]) => d > 0 && buys(`${SOURCES_PREFIX}${colour}`)));
      if (deck.length === before && toBuy.size > 0) {
        landPhase(openLands, once, 'fill', null, toBuy);
      }
    }
    if (deck.length === before) landPhase(landPool, once, 'pick', landStop);
    // Under the floor a land still earns its slot when basics can't finish the mana base without it.
    if (deck.length === before && landStop !== null) {
      const ahead = withBasicsOnly();
      if ([...ahead.short.values()].some((d) => d > 0)) {
        landPhase(landPool, once, 'pick', null, ahead.short);
      }
      if (deck.length === before && ahead.basicsOver) landPhase(landPool, once, 'pick', null);
    }
    if (deck.length === before && buys(BASIC_LANDS_LINE)) landPhase(openLands, once, 'fill', floor);
    if (deck.length === before) break;
  }

  const split = placeBasics(basicSlots());
  const basics: BuildBasics[] = [...split]
    .sort(([a], [b]) => colourOrder(a) - colourOrder(b))
    .flatMap(([colour, quantity]) => {
      const card = input.basics.get(colour);
      return card && quantity > 0 ? [{ card: card.summary, quantity }] : [];
    });
  const basicTotal = basics.reduce((sum, b) => sum + b.quantity, 0);

  // A collection build names the Deck stats lines it left short: the collection had nothing more for them. A line over
  // its band is not a gap (more cards wouldn't help), except basic lands: too many of them means too few nonbasic lands.
  const collectionGaps: string[] = [];
  if (fromCollection) {
    const under = (held: number, target: number) => held < lowerEdge(target);
    for (const t of targets) if (under(roleCounts.get(t.roleId) ?? 0, t.target)) collectionGaps.push(t.roleId);
    for (const [type, target] of typeTargets) if (under(typeCounts.get(type) ?? 0, target)) collectionGaps.push(type);
    // The curve reads as one line (T144): a gap only when it is off as Deck stats grades it, with a bar short.
    const curveHeld = (curveBars ?? []).map((target, bar) => ({ value: curveCounts.get(curveBucket(bar)) ?? 0, target }));
    if (curveCardsOff(curveHeld) > CURVE_CARDS_OFF_MAX && curveHeld.some((b) => under(b.value, b.target))) collectionGaps.push(CURVE_LINE);
    if (basicTotal > upperEdge(basicTarget)) collectionGaps.push(BASIC_LANDS_LINE);
    const finalShort = deficits(basicEntries(split));
    for (const n of needs) if ((finalShort.get(n.colour) ?? 0) > 0) collectionGaps.push(`${SOURCES_PREFIX}${n.colour}`);
  }

  // Kept cards are scored against the rest of the build, as cuts measure a card: m(c | deck − c).
  const finalCounts = new Map(roleCounts);
  for (const id of deck) {
    if (origins.get(id) !== 'kept') continue;
    const others = deck.filter((other) => other !== id);
    const counts = new Map(finalCounts);
    for (const role of roles.get(id) ?? []) counts.set(role, (counts.get(role) ?? 1) - 1);
    const buckets = deckCurve(
      others.flatMap((o) => (cards.has(o) ? [{ manaValue: cards.get(o)!.summary.manaValue, isLand: isLand(o) }] : [])),
    );
    const affinity = pairs ? deckAffinity(id, others, pairs.lifts, pairs.weights, scoring.affinity) : null;
    pickScores.set(id, suggestionOf(id, marginal(id, affinity, roleShortfalls(counts, targets), buckets)));
  }

  const groups = ADD_CATEGORIES.map((category) => ({
    category,
    cards: deck
      .flatMap((id): BuildCard[] => {
        const s = pickScores.get(id);
        return s && s.category === category ? [{ ...s, origin: origins.get(id) ?? 'pick' }] : [];
      })
      .sort((a, b) => b.score.total - a.score.total || byStaple(a.score, b.score) || a.card.name.localeCompare(b.card.name)),
  })).filter((g) => g.cards.length > 0);

  // The finished build against the bracket rules, and the combos it is one card short of.
  const main = deck.map((id) => pickScores.get(id)?.card.id ?? id);
  const finalIds = [...commanders, ...main, ...basics.map((b) => b.card.id as number)];
  const finalSet = new Set(finalIds);
  const complete = bracketFacts.combos.filter((c) => c.pieces.every((p) => finalSet.has(p))).map((c) => ({ ...c, missing: null }));
  let signals = bracketSignals(finalIds, isGameChanger, bracketFacts.cards, complete.filter(isCheckedComplete), rules);
  if (power?.cuts) {
    const spells = main.filter((id) => !(bracketFacts.catalog?.get(id)?.land ?? isLand(id)));
    signals = readPower(signals, spells, power.cuts, power.rate);
    if (bracketFacts.catalog) {
      const guard = changeGuard(main, commanders, bracket, bracketFacts);
      signals.liftIds = liftCards(
        bracketFacts.catalog,
        new Set([...main, ...commanders]),
        mask,
        signals.competitiveShare ?? 0,
        (id, picked) =>
          (cards.has(id) || (!budgeted && tournament)) &&
          guard(id, picked) &&
          (context.includeGameChangers || !isGameChanger(id)) &&
          affordable(id),
        (id) => fromCollection && (cards.has(id) ? supplied(id) : availability.of(id).status === 'available'),
        // Sized to the bracket's window, so the power offer's rebuild doesn't overshoot it (Gwen at 3, 2026-12-15).
        power.target ? { spellRates: spells.map(power.rate), target: power.target, ceiling: power.ceiling } : undefined,
      );
    }
  }
  const oneShort = bracketFacts.combos.flatMap((c): ComboFacts[] => {
    const missing = c.pieces.filter((p) => !finalSet.has(p));
    return missing.length === 1 && cards.has(missing[0] ?? 0) ? [{ ...c, missing: missing[0] ?? null }] : [];
  });
  const combos = completeACombo(
    { ...bracketFacts, combos: oneShort },
    bracket,
    excluded,
    (id) => {
      const card = cards.get(id);
      if (!card) return undefined;
      const affinity = pairs ? deckAffinity(id, deck, pairs.lifts, pairs.weights, scoring.affinity) : null;
      const owning = owningOf(card, availability, standIns);
      // A combo is offered only when the money left after the build pays for its missing card.
      if (!allowed(id)) return undefined;
      if (!affordable(id, fromCollection && owning.owned !== null)) return undefined;
      return {
        suggestion: suggestionOf(id, marginal(id, affinity, roleShortfalls(roleCounts, targets), curveCounts)),
        supplied: !fromCollection || owning.owned !== null,
      };
    },
    fromCollection,
    scoring,
  );

  const filledByValue = deck.filter((id) => origins.get(id) === 'fill').length;
  const feasibility: BuildFeasibility = {
    slots,
    filled: deck.length - filledByValue + basicTotal,
    filledByValue,
    open: slots - deck.length - basicTotal,
    collectionGaps,
  };

  const fillPrices = deck.filter((id) => origins.get(id) === 'fill').map((id) => cards.get(id)?.summary.price);
  const asOf = fillPrices.reduce<IsoDateTime | null>((latest, p) => (p && (latest === null || p.asOf > latest) ? p.asOf : latest), null);
  // A second pass lays the lands afresh, so a land the win plan named may not be there.
  if (chosen && !winPlan?.pieces.every(held)) winPlan = undefined;
  return {
    groups,
    ...(input.includeWinPlan && winPlan ? { winPlan } : {}),
    ...(chosen ? { reachedBy: chosen.by } : {}),
    basics,
    landTarget,
    combos,
    estimatedBracket: estimateBracket(signals, rules),
    bracketSignals: signals,
    feasibility,
    ...((fill === 'value' || buyFor.size > 0 || budgeted) && fromCollection
      ? { fillCost: { usd: round2(fillPrices.reduce((sum, p) => sum + (p?.usd ?? 0), 0)), cards: filledByValue, asOf } }
      : {}),
  };
}
