import type { CardSummary, TagRef } from './cards';
import type { DeckPower, BracketSignals, CommanderKeyRef, CorpusConfidence, DeckInput } from './decks';
import type { Bracket, CardId, DeckId, IsoDateTime, TagId } from './ids';
import type { PricedStore } from './shop';

export type RecMode = 'collection_less' | 'collection_aware';

export type OwnershipInput =
  /** Anonymous: collection lives in IndexedDB; ids sent per request. */
  | {
      kind: 'session';
      catalogEpoch: string;
      ownedCardIds: CardId[];
      /** Copies of each card in `ownedCardIds`, in the same order. Omitted means one copy each (clients before v20). */
      quantities?: number[];
    }
  /** Authenticated: server joins the persisted collection, and the copies the player's built decks hold. */
  | {
      kind: 'account';
      /** The saved deck being improved, if any: the copies it holds are its own, never a conflict. */
      deckId?: DeckId;
    };

/**
 * What a collection does to suggestions. only (the default): suggest cards the collection can supply, plus a separate
 * buy list of unowned cards that would do clearly better (cuts flag unowned cards). first: suggest from everything,
 * with owned cards ranked ahead of comparable ones; scores themselves are unchanged.
 */
export type OwnershipMode = 'only' | 'first';

export interface RecContext {
  deck: DeckInput;
  bracket: Bracket;
  bracketSource: 'inferred' | 'user';
  /**
   * The Tournament (cEDH) switch (v49), read only at bracket 5: on, the request reads tournament play rates and aims at
   * tournament play. Absent or off, bracket 5 reads the high group's rates with no tournament target.
   */
  competitive?: boolean;
  includeGameChangers: boolean;
  /** null = collection-less mode */
  ownership: OwnershipInput | null;
  /** How `ownership` applies. Omitted means 'only', which is what every client before v13 meant. */
  ownershipMode?: OwnershipMode;
  /**
   * The Deck stats lines the player opened to unowned cards (v35), by key: a role id, a card type, 'curve',
   * 'basicLands' or a colour's 'sources:B'. Read in 'only' mode alone: a card the collection doesn't supply counts as
   * supplied for such a line while the line is short, and shows as not owned with its price.
   */
  buyFor?: string[];
  /**
   * The player's budget (v37), absent when none is set. An unowned card over the effective cap (the lower of the two)
   * is left out, and so is an unpriced unowned one; owned cards and basic lands always pass. A build reads
   * `spendLeftUsd` as the whole deck's spend and lowers it as it places unowned cards.
   */
  budget?: RecBudget;
  /**
   * The store the player buys from, when it isn't TCGplayer (v64): cards are priced at it, so the budget, what is spent
   * and what a suggestion costs are its prices. A card it doesn't list keeps TCGplayer's. Ranking is the same at any
   * store.
   */
  store?: PricedStore;
}

/** A budget as a request carries it (v37). Either field may be absent; an empty budget is sent as none. */
export interface RecBudget {
  /** Most an unowned card may cost. */
  cardCapUsd?: number;
  /** Money left to spend this round: the player's spend budget minus what the round has spent so far. */
  spendLeftUsd?: number;
}

/**
 * tag: does the same job (functional tag similarity) · manaValue: similar cost · staple: how widely the card is
 * reprinted, especially in Commander precons · corpus: play rate with this commander · votes: community votes.
 */
/**
 * `role`: the card fills a role the deck is short on (cards to add). `curve`: the deck is short of cards at the card's
 * mana value against the commander's learned curve (cards to add; weight 0 until the evaluation passes it). `deck`:
 * how strongly the card connects to the cards already in the deck, from which cards decks run together (T064).
 */
export type ScoreComponent = 'tag' | 'manaValue' | 'staple' | 'corpus' | 'votes' | 'role' | 'curve' | 'deck' | 'mana';

export interface ScoreBreakdown {
  /** 0..1 */
  total: number;
  /** Each normalized 0..1; null when the component is unavailable. */
  components: Record<ScoreComponent, number | null>;
  /** Weights actually applied after renormalizing over available components. */
  effectiveWeights: Record<ScoreComponent, number>;
}

export interface TagMatch {
  targetTag: TagRef;
  candidateTag: TagRef;
  /** Shared ancestor when not an exact match. */
  via: TagRef | null;
  /** 0 = exact match */
  distance: number;
}

export interface CorpusEvidence {
  /** 'commander': counted over the commander's decks. 'colors': over every corpus deck the card's colors allow, when the commander has no decks yet. */
  scope: 'commander' | 'colors';
  decksWith: number;
  /** Decks counted: the commander's, or every deck the card's colors allow (see scope). */
  commanderDeckCount: number;
  inclusionRate: number;
  synergy: number;
  /** Too few decks could have run the card yet (usually a new card): its play rate isn't used, and it's scored like a typical option. */
  limited: boolean;
  /**
   * Counted partly over borrowed decks (CommanderKeyRef.borrowedDeckCount) at their reduced weight, so decksWith and
   * commanderDeckCount are weighted estimates rather than deck counts. Absent otherwise.
   */
  pooled?: boolean;
}

export interface VoteSummary {
  /** Bayesian average, 0..1; equals the global prior when voteCount is 0. */
  score: number;
  voteCount: number;
  /** The caller's own vote on this pair (0 when they haven't voted); null when unknown. Signed-out voters are identified per visitor. */
  myVote: -1 | 0 | 1 | null;
}

/** What happened to a suggestion list (T065): it was shown, or the player took or passed on one card from it. */
export type RecEventKind = 'shown' | 'accepted' | 'declined';

/** Which list: cards to add, cards to cut, replacements for a card, or a built deck. */
export type RecEventMode = 'add' | 'cut' | 'swap' | 'build';

/**
 * One event for the live accept rate (T065), recorded per visitor like swap votes and never read back by the client.
 * A list shown gets a client-generated batch id, and each decision on a card from it names that batch.
 */
export interface RecEvent {
  kind: RecEventKind;
  mode: RecEventMode;
  /** Client-generated UUID, one per list shown. */
  batchId: string;
  /** shown: the list's cards in the order shown. accepted or declined: the one card. */
  cardIds: CardId[];
  /** accepted or declined: the card's place in the list, 0 first. */
  position?: number;
  /** swap: the card being replaced. */
  targetCardId?: CardId;
  commanderIds: CardId[];
  bracket: Bracket;
  /** The collection setting the list was made with. */
  collection: 'none' | OwnershipMode;
  /** accepted or declined: the card's score components as shown. */
  components?: Partial<Record<ScoreComponent, number | null>>;
}

/** Where a vote was cast: the deck tool's swipe view, or the standalone card rater with no decklist. */
export type VoteSource = 'deck' | 'rater';

/**
 * What the voter saw when they voted, so votes can later be weighed per shared tag and against the other candidates
 * shown for the same card.
 */
export interface VoteContext {
  source: VoteSource;
  /** Client-generated UUID grouping the votes from one sitting. */
  sessionId: string;
  /** The deck's commanders (at most 2); empty when rating without a commander. */
  commanderIds: CardId[];
  /** This candidate's position in the order shown, 0 first. */
  position: number;
  /** Every candidate shown for this target in the sitting, in order. */
  shownCardIds: CardId[];
  /** Tags shown as the job both cards do (TagMatch.candidateTag ids). */
  matchedTagIds: TagId[];
}

/** Cards dealt for the standalone card rater, for a commander or partner pair. */
export interface RaterDeal {
  commanderKey: CommanderKeyRef;
  /** Cards to rate replacements for, most played first (the rater shuffles them): what the commander's decks play, or cards widely played in its colors when it has no decks. Lands are left out. */
  cards: CardSummary[];
}

export type CostBasis = 'buy_replacement_vs_buy_target' | 'owned_replacement' | 'both_owned' | 'price_unavailable';

/** Estimate only. Negative = saves money. */
export interface CostDelta {
  usd: number | null;
  basis: CostBasis;
  asOf: IsoDateTime | null;
}

export interface OwnedInfo {
  /** Copies owned: of the card, or of the twin standing in for it. */
  quantity: number;
  /**
   * The card shown is an owned rules-identical twin standing in for this one, which the scores were read for (it is
   * the more played name). Absent when the card itself is owned.
   */
  standsInFor?: { id: CardId; name: string };
}

/** A saved deck marked built that holds a copy a suggestion would need. */
export interface DeckConflict {
  deckId: DeckId;
  code: string;
  name: string;
}

/** Why an unowned card is on the buy list ('only' mode with a collection). */
export interface BuyValue {
  /** How much higher it scores than the best card the collection supplies for the same slot (its add group, or the swap). */
  gain: number;
  /** gain / max(price, price floor): what the buy list is ranked by. null when the card has no price. */
  valueScore: number | null;
}

/**
 * The rung of the swap ladder that found a replacement (T088): 'tags' similar functional tags, 'role' a shared tracked
 * role, 'slot' the same card type at a close mana value. A lower rung is read only when those above give too few.
 */
export type SwapMatch = 'tags' | 'role' | 'slot';

export interface SwapSuggestion {
  card: CardSummary;
  /** Rules-identical to the target under a different name (e.g. a Universes Beyond rename). */
  functionalTwin: boolean;
  match: SwapMatch;
  score: ScoreBreakdown;
  /** 'tags': the tag pairs behind the match. 'role': the shared roles, each as its own target and candidate tag. 'slot': empty. */
  matchedTags: TagMatch[];
  corpus: CorpusEvidence | null;
  votes: VoteSummary;
  costDelta: CostDelta;
  owned: OwnedInfo | null;
  /** Every owned copy is held by these built decks: the player can ask for swaps there to free one. */
  conflicts?: DeckConflict[];
  /** The deck cards it connects to most (decks run them together), strongest first; absent without any. */
  pairedWith?: CardId[];
}

export type BuySwapSuggestion = SwapSuggestion & BuyValue;

export interface SwapResult {
  mode: RecMode;
  target: CardSummary;
  confidence: CorpusConfidence;
  suggestions: SwapSuggestion[];
  /** 'only' mode: unowned replacements worth buying, best value first. Shown apart from the suggestions, as such. */
  buyList?: BuySwapSuggestion[];
  /** 'NO_TAGS_ON_TARGET' is no longer returned (v36): a card with no tags gets the slot rung. */
  emptyReason?: 'NO_TAGS_ON_TARGET' | 'NOTHING_OWNED_FITS' | 'NO_CANDIDATES';
}

/**
 * A card worth buying for a deck the collection fully supplies (v40): one swap buy list's card, with the deck card it
 * would replace. `gain` is how much it beats the best card the collection supplies for that slot.
 */
export type UpgradeSuggestion = BuySwapSuggestion & { target: CardSummary };

/** Upgrades worth buying (v40), best gain first; empty when nothing beats what the collection supplies. */
export interface UpgradesResult {
  suggestions: UpgradeSuggestion[];
}

export type CardCategory = 'creature' | 'instant' | 'sorcery' | 'artifact' | 'enchantment' | 'planeswalker' | 'battle' | 'land';

export interface AddSuggestion {
  card: CardSummary;
  category: CardCategory;
  score: ScoreBreakdown;
  corpus: CorpusEvidence | null;
  /** Roles this card fills that the deck is short on vs the commander's role profile. */
  fillsRoles: TagRef[];
  owned: OwnedInfo | null;
  /** Every owned copy is held by these built decks: the player can ask for swaps there to free one. */
  conflicts?: DeckConflict[];
  /** Combos this card would complete that are above the deck's bracket: adding it takes the deck over the line. */
  completesOverBracket?: ComboRef[];
  /** The deck cards it connects to most (decks run them together), strongest first; absent without any. */
  pairedWith?: CardId[];
}

export type BuyAddSuggestion = AddSuggestion & BuyValue;

/** A Commander Spellbook combo. Credit and link Commander Spellbook wherever one shows. */
export interface ComboRef {
  /** Commander Spellbook's variant id: one exact set of cards. */
  id: string;
  /** The combo's page on commanderspellbook.com. */
  url: string;
  /**
   * What it does: the standalone results ("Win the game"), the one that matters most first (app_config's combo result
   * classes), then those that matter in context. Show results[0] when there's room for one.
   */
  results: string[];
  /** The lowest bracket it belongs in, from Spellbook's bracket tag. */
  minBracket: Bracket;
}

/** "Complete a combo": a combo the deck is one named card short of, which its bracket allows. */
export interface ComboSuggestion extends ComboRef {
  /** The card the deck is missing. */
  card: CardSummary;
  /** The pieces already in the deck. */
  pieceIds: CardId[];
  /** Pieces Spellbook names by template ("a Legendary Elemental Creature"): also needed, not checked. */
  alsoNeeded: string[];
  /** The missing card's score as a card to add. */
  score: ScoreBreakdown;
  owned: OwnedInfo | null;
  conflicts?: DeckConflict[];
}

export interface AddResult {
  mode: RecMode;
  commanderKey: CommanderKeyRef;
  confidence: CorpusConfidence;
  groups: { category: CardCategory; suggestions: AddSuggestion[] }[];
  /** 'only' mode: unowned cards worth buying, best value first, every group together. Shown apart, as such. */
  buyList?: BuyAddSuggestion[];
  /**
   * "Complete a combo": its own group, best result first. Credited and linked to Commander Spellbook. Combos whose
   * missing card isn't owned come in every mode (`owned` null), so the client can show them apart as upgrades.
   */
  combos?: ComboSuggestion[];
  /** Unowned candidates left out for having no price (v37). Set only when the request carries a budget. */
  unpricedSkipped?: number;
}

/**
 * What a build fills its open slots with once the collection runs out (T063). none: leave them open and say so in the
 * feasibility report. value: fill them with unowned cards by score above the quality floor per dollar.
 */
export type BuildFill = 'none' | 'value';

/**
 * Where a card in a build came from: the cards the player kept, the build's own picks, or an unowned card (the value
 * fill, or a card for a line the player opened to buying, `RecContext.buyFor`).
 */
export type BuildOrigin = 'kept' | 'pick' | 'fill';

/** A card in a build: scored as a card to add at the moment it was picked (kept cards against the rest of the build). */
export interface BuildCard extends AddSuggestion {
  origin: BuildOrigin;
}

/** Copies of one basic land in a build, split across the colours by the spells' mana symbols. */
export interface BuildBasics {
  card: CardSummary;
  quantity: number;
}

/** What a build could not fill. Said plainly, so the player can choose the value fill. */
export interface BuildFeasibility {
  /** Cards the deck holds besides its commanders (99, or 98 with a partner). */
  slots: number;
  /** Slots filled from the collection (or from every card without one): kept cards, picks and basic lands. */
  filled: number;
  /** Slots filled with unowned cards: the value fill's, and those bought for a line in `RecContext.buyFor`. */
  filledByValue: number;
  /** Slots still open. */
  open: number;
  /**
   * Deck stats lines a collection build left short because the collection had nothing more for them, by key: a role
   * id, a card type, 'curve' (a bar under its band), a colour's 'sources:B', or 'basicLands' when too few nonbasic
   * lands left basics over their band. A line over its band for any other reason is not a gap (v35). Empty without a
   * collection.
   */
  collectionGaps: string[];
}

/** The value fill's running total: estimates, shown with their date. */
export interface BuildCost {
  usd: number;
  cards: number;
  asOf: IsoDateTime | null;
}

/** A deck built for a commander and a bracket (T063). */
export interface BuildResult {
  mode: RecMode;
  commanderKey: CommanderKeyRef;
  confidence: CorpusConfidence;
  /** Every card but the basic lands, grouped like cards to add, best first in each group. */
  groups: { category: CardCategory; cards: BuildCard[] }[];
  basics: BuildBasics[];
  /** The lands the build aimed for (the commander's decks, or a typical count for its colours), basics included. */
  landTarget: number;
  /** "Complete a combo": combos the build is one card short of that the bracket allows. Credited and linked. */
  combos: ComboSuggestion[];
  /**
   * The finished build's estimate. A build treats every bracket rule as a limit, so only kept cards (the deck it started
   * from) can lift it above the bracket asked for; and the estimate includes competitive share when calibrated.
   */
  estimatedBracket: Bracket;
  bracketSignals: BracketSignals;
  /** Evidence for explaining a shortfall. An unrestricted comparison alone cannot establish its cause. */
  shortfall?: {
    reason: string;
    unrestricted: Bracket | null;
    missingIds: CardId[];
    budgeted: boolean;
    excludesGameChangers: boolean;
    openSlots: number;
    winPlan: string | null;
  };
  feasibility: BuildFeasibility;
  /** With `fill: 'value'` or lines in `buyFor`: what the unowned cards in the build cost. */
  fillCost?: BuildCost;
}

/** A card Fix may bring in or take out (v35), with what the engine (`@mtg/core/journey` `fix.ts`) needs to judge it. */
export interface FixCard {
  /** Carries its tracked roles (`CardSummary.roles`), so Deck stats counts it the moment it moves. */
  card: CardSummary;
  roles: readonly string[];
  /** In cards: the add score m(c | deck). Deck cards: how well the card fits (1 minus its cut score). 0..1. */
  score: number;
  owned: OwnedInfo | null;
  /**
   * Set on an in card the collection doesn't supply: the lines in `RecContext.buyFor` it helps. Fix brings it in for
   * those lines only, after every card the collection supplies. Shown as not owned, with its price and date.
   */
  buyFor?: readonly string[];
}

/** What Fix pairs its moves from. */
export interface FixPool {
  power?: DeckPower;
  /** Forbidden combinations reachable through several successive changes. */
  forbidden?: CardId[][];
  extraTurns?: CardId[];
  /**
   * Candidates to bring in: each Deck stats line's best, in the order Fix tries them (best first; in 'first' mode an
   * owned card ahead of an unowned one that scores a little higher). Basic lands of the deck's colours are always
   * here, last.
   */
  ins: FixCard[];
  /** Every main-deck card, basic lands included. */
  deck: FixCard[];
}

/**
 * Fix's pool for a deck (v35). The client pairs the moves itself (`nextFixMove`, `planFixes`) against its live deck,
 * so one read serves a whole round; the scores are those of this read.
 */
export interface FixResult {
  mode: RecMode;
  confidence: CorpusConfidence;
  pool: FixPool;
  /** Main-deck cards no deck under these commanders may hold (not legal, outside their colours): Fix's first line. */
  illegalIds: CardId[];
}

export type CutReason =
  | 'NOT_LEGAL'
  | 'OUTSIDE_COLOR_IDENTITY'
  | 'LOW_SYNERGY'
  | 'ROLE_REDUNDANT'
  | 'GAME_CHANGER_EXCLUDED'
  | 'OVER_BRACKET_GC_LIMIT'
  /** Mass land denial below the bracket that allows it: a hard limit, so a mandatory cut. */
  | 'OVER_BRACKET_MLD'
  /** A piece of a combo above the deck's bracket. Flagged, with a cut offered. */
  | 'OVER_BRACKET_COMBO'
  /** More extra-turn cards than the bracket allows, or a piece of an extra-turn loop. Flagged, with a cut offered. */
  | 'OVER_BRACKET_EXTRA_TURNS'
  /** Connects to little else in the deck: decks that run it rarely run the rest (T064; off until evaluated). */
  | 'LOW_AFFINITY'
  | 'HIGH_MANA_VALUE'
  | 'NOT_OWNED'
  /** Breaks the deck's companion's deckbuilding condition (v47): a mandatory cut. */
  | 'COMPANION_CONDITION';

/**
 * mandatory: the card works against the deck (breaks a rule, or the commander's decks all but never run it); cut it
 * whatever replaces it. suggested: a weaker fit, worth swapping for something better.
 */
export type CutSeverity = 'mandatory' | 'suggested';

export interface CutSuggestion {
  card: CardSummary;
  /** 0..1, higher = stronger cut candidate */
  cutScore: number;
  reasons: CutReason[];
  /** Mandatory cuts come first in `CutResult.suggestions`. */
  severity: CutSeverity;
  corpus: CorpusEvidence | null;
  owned: OwnedInfo | null;
}

export interface CutResult {
  mode: RecMode;
  confidence: CorpusConfidence;
  suggestions: CutSuggestion[];
}

/** What a request for pairs is for (v63): the round's Swap step, or the cards Upgrades may offer to buy. */
export type SwapPairsPurpose = 'swap' | 'upgrades';

/** A swap the round has made: `replacementId` went in for `targetId`. */
export interface SwappedCard {
  targetId: CardId;
  replacementId: CardId;
}

/** One of the deck's weaker cards with the replacements found for it (v63). */
export interface SwapPairing {
  cut: CutSuggestion;
  /** Never empty. 'swap': the one to lead with first, the rest as ranked. */
  replacements: SwapSuggestion[];
}

/** The pairs worth a decision (v63), weakest card first. A card with nothing better is left out. */
export interface SwapPairsResult {
  mode: RecMode;
  confidence: CorpusConfidence;
  pairs: SwapPairing[];
}
