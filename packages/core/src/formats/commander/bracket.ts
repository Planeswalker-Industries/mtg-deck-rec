import { z } from 'zod';
import type { Bracket, BracketLimits, BracketSignals, CardId, ComboRef, DeckCombo, GameChangerCategory } from '../../contract';
import { fitsIdentity } from './color-identity';

/**
 * The lowest bracket that is offered Game Changers by default: the first whose rules allow any
 * (app_config.brackets.gameChangerLimits allows none at 1 and 2). supabase/tests/bracket-rules.sql checks the row
 * against this number, and the game-changers-from mirror in scripts/check-rules.mjs keeps the two numbers equal.
 */
export const GAME_CHANGERS_FROM_BRACKET: Bracket = 3;

/** Game Changers are excluded from suggestions by default below GAME_CHANGERS_FROM_BRACKET and included from it. */
export function defaultIncludeGameChangers(bracket: Bracket): boolean {
  return bracket >= GAME_CHANGERS_FROM_BRACKET;
}

/** The brackets an estimate can land in below the top, lowest first: 1 against 2 depends on intent. */
const RULES_BRACKETS: readonly Bracket[] = [2, 3, 4];
/** What a deck too strong for every estimated bracket is called: Unlimited has no limits. */
const HIGHEST_RULES_ESTIMATE: Bracket = 5;
/** A combo of this many pieces (cards, commanders and template slots) is a two-card combo (Brackets, Dec 2026). */
export const TWO_CARD_COMBO_PIECES = 2;
/** Pieces in a combo of the commander and two more cards. */
export const COMMANDER_COMBO_PIECES = 3;
/** Lift cards a deck's signals carry, and the most a power offer reserves: enough to choose from, few enough to price. */
export const MAX_LIFT_CARDS = 10;

const bracketNumber = z.int().min(1).max(5);
// Keyed by bracket number: a key that isn't one ("03", "3 ") would otherwise lift that bracket's limit unnoticed. A
// bracket left out has no limit; 0 allows none.
const perBracketLimits = z.partialRecord(z.enum(['1', '2', '3', '4', '5']), z.int().min(0));
type PerBracketLimits = z.infer<typeof perBracketLimits>;

/** The Tagger roles a non-combo win route is assembled from (`winRoutes.tagIds`). */
export const WIN_ROLES = ['overrun', 'typalPayoff', 'deathDrain', 'sacrificeOutlet', 'tokenEngine', 'tokenDamage'] as const;
export type WinRole = (typeof WIN_ROLES)[number];

/**
 * How Build finds a way to win at 3 to 5 (T139): which Spellbook results win on their own, which need an attacker, and
 * the Tagger tags (UUIDs, children through the hierarchy) of the cards a combat or drain finish is made of. Absent: no
 * win step.
 */
const winRoutesSchema = z.object({
  maxComboPieces: z.int().min(1),
  /** Patterns of Spellbook results that end the game by themselves. */
  comboWinResults: z.array(z.string()),
  /** Patterns of Spellbook results that win only with a creature to attack with. */
  combatResults: z.array(z.string()),
  /** Creatures (commanders and picks included) a board needs before a combat or drain finish counts. */
  wideBoardCreatures: z.int().min(0),
  /** Creatures sharing one type before a typal payoff counts. */
  sharedTypeMinimum: z.int().min(1),
  /** Per role, tag sets: a card fits the role when it carries every tag of one set. */
  tagIds: z.object(
    Object.fromEntries(WIN_ROLES.map((role) => [role, z.array(z.array(z.string()).min(1))])) as Record<
      WinRole,
      z.ZodArray<z.ZodArray<z.ZodString>>
    >,
  ),
  /** Patterns of Spellbook results a later loop must have to join a combat or drain finish at 4. */
  supportResults: z.object({ combat: z.array(z.string()), drain: z.array(z.string()) }),
  /**
   * Patterns of Spellbook's notable prerequisites that ask for nothing beyond the pieces and an ordinary board ("An
   * opponent cannot block …", "… does not have summoning sickness"). Collate marks a combo as needing setup when a line
   * matches none of them. Read by Postgres (`~*`), so no `\\b` and no lookbehind. Absent: every line is setup.
   */
  setupFreeLines: z.array(z.string()).optional(),
});

/**
 * `app_config.brackets` (T060; owner answers 2026-10-05; Wizards' Dec 2026 update, T141): the Tagger tags that mark mass
 * land denial and extra turns, the bracket mass land denial is allowed from, the extra-turn cards, Game Changers and
 * Game Changers of each category each bracket allows (a bracket not listed has no limit), the combo results that mean
 * an extra-turn loop with the bracket that allows one, and the brackets two-card combos, and combos of the commander and
 * two more cards, are allowed from.
 */
export const bracketRulesSchema = z.object({
  powerCuts: z
    .object({ 2: z.number().min(0).max(1), 3: z.number().min(0).max(1), 4: z.number().min(0).max(1), 5: z.number().min(0).max(1) })
    .refine((c) => c[2] <= c[3] && c[3] < c[4] && c[4] < c[5])
    .optional(),
  massLandDenialTagIds: z.array(z.string()),
  extraTurnTagIds: z.array(z.string()),
  massLandDenialFromBracket: bracketNumber,
  maxExtraTurnCards: perBracketLimits,
  extraTurnLoopResults: z.array(z.string()),
  extraTurnLoopFromBracket: bracketNumber,
  // The three Dec 2026 keys (T141) may be missing while a deploy runs ahead of its migration (a develop preview reads
  // main's settings): no Game Changer or category limits, and combos keep Spellbook's label.
  gameChangerLimits: perBracketLimits.default({}),
  /** By `game_changer_categories.key`; a category not listed has no limit of its own. */
  categoryLimits: z.record(z.string(), perBracketLimits).default({}),
  twoCardComboFromBracket: bracketNumber.optional(),
  /** From which bracket the commander and two more cards may make a combo (`comboMinBracket`); absent: Spellbook's label. */
  commanderComboFromBracket: bracketNumber.optional(),
  winRoutes: winRoutesSchema.optional(),
});

export type BracketRules = z.infer<typeof bracketRulesSchema>;

/** `app_config.brackets`, validated. Throws on a missing or malformed value. */
export function parseBracketRules(value: unknown): BracketRules {
  const parsed = bracketRulesSchema.safeParse(value);
  if (!parsed.success) throw new Error(`app_config.brackets is missing or malformed: ${parsed.error.message}`);
  return parsed.data;
}

/**
 * The limits without the tag ids they were read with, for the client (`StatTargets.bracketLimits`), with every Game
 * Changer category, its name and its cards.
 */
export function bracketLimitsOf(
  rules: BracketRules,
  cards: Pick<BracketCards, 'gameChangerCategories' | 'categoryNames' | 'everyDeck'>,
): BracketLimits {
  const members = new Map<string, CardId[]>();
  for (const [id, key] of cards.gameChangerCategories ?? []) {
    const list = members.get(key);
    if (list) list.push(id as CardId);
    else members.set(key, [id as CardId]);
  }
  const gameChangerCategories: GameChangerCategory[] = (cards.categoryNames ?? []).map(({ key, name }) => ({
    key,
    name,
    cardIds: (members.get(key) ?? []).sort((a, b) => a - b),
  }));
  // The schema holds every bracket number to 1-5, which is what `Bracket` names.
  return {
    massLandDenialFromBracket: rules.massLandDenialFromBracket as Bracket,
    maxExtraTurnCards: rules.maxExtraTurnCards,
    extraTurnLoopResults: rules.extraTurnLoopResults,
    extraTurnLoopFromBracket: rules.extraTurnLoopFromBracket as Bracket,
    gameChangerLimits: rules.gameChangerLimits,
    categoryLimits: rules.categoryLimits,
    ...(rules.twoCardComboFromBracket !== undefined ? { twoCardComboFromBracket: rules.twoCardComboFromBracket as Bracket } : {}),
    gameChangerCategories,
    ...(cards.everyDeck?.length ? { everyDeckIds: cards.everyDeck.map((id) => id as CardId) } : {}),
  };
}

export const massLandDenialAllowed = (bracket: Bracket, rules: BracketRules): boolean => bracket >= rules.massLandDenialFromBracket;

const limitAt = (limits: PerBracketLimits, bracket: Bracket): number =>
  limits[String(bracket) as keyof PerBracketLimits] ?? Number.POSITIVE_INFINITY;

/** Extra-turn cards the bracket allows; no limit for a bracket the rules don't list. */
export const extraTurnLimit = (bracket: Bracket, rules: Pick<BracketRules, 'maxExtraTurnCards'>): number =>
  limitAt(rules.maxExtraTurnCards, bracket);

/** Game Changers the bracket allows in all; no limit for a bracket the rules don't list. */
export const gameChangerLimit = (bracket: Bracket, rules: Pick<BracketRules, 'gameChangerLimits'>): number =>
  limitAt(rules.gameChangerLimits, bracket);

/** Game Changers of one category the bracket allows; no limit for a category or bracket the rules don't list. */
export const categoryLimit = (category: string, bracket: Bracket, rules: Pick<BracketRules, 'categoryLimits'>): number => {
  const limits = rules.categoryLimits[category];
  return limits ? limitAt(limits, bracket) : Number.POSITIVE_INFINITY;
};

/** One bracket limit as a deck uses it at the bracket asked: Deck stats' rows, Fix's reason, Build's notice. */
export interface BracketLimitUse {
  /** `GAME_CHANGERS_LIMIT`, a Game Changer category key, `MASS_LAND_DENIAL_LIMIT` or `EXTRA_TURNS_LIMIT`. */
  key: string;
  label: string;
  count: number;
  /** What the bracket allows; null for no limit. */
  limit: number | null;
}

export const GAME_CHANGERS_LIMIT = 'gameChangers';
export const MASS_LAND_DENIAL_LIMIT = 'massLandDenial';
export const EXTRA_TURNS_LIMIT = 'extraTurns';

export const limitOver = (use: BracketLimitUse): boolean => use.limit !== null && use.count > use.limit;

/** "Permanent Fast Mana 1 of 0", or "Tutors 2" for a limit the bracket doesn't set. */
export const limitUseText = (use: BracketLimitUse): string =>
  use.limit === null ? `${use.label} ${use.count}` : `${use.label} ${use.count} of ${use.limit}`;

const finite = (n: number): number | null => (Number.isFinite(n) ? n : null);

/**
 * The deck's use of each bracket limit at the bracket asked, from the cards it holds (commanders included). Game
 * Changers always; a category when the deck holds one or the bracket allows fewer of it than Game Changers in all;
 * mass land denial and extra turns when the deck holds any.
 */
export function bracketLimitUse(
  holds: (id: CardId) => boolean,
  counts: { gameChangers: number; massLandDenial: number; extraTurns: number },
  chosen: Bracket,
  limits: BracketLimits,
): BracketLimitUse[] {
  const total = gameChangerLimit(chosen, limits);
  const uses: BracketLimitUse[] = [{ key: GAME_CHANGERS_LIMIT, label: 'Game Changers', count: counts.gameChangers, limit: finite(total) }];
  for (const category of limits.gameChangerCategories) {
    const count = category.cardIds.filter(holds).length;
    const limit = categoryLimit(category.key, chosen, limits);
    if (count > 0 || limit < total) uses.push({ key: category.key, label: category.name, count, limit: finite(limit) });
  }
  if (counts.massLandDenial > 0)
    uses.push({
      key: MASS_LAND_DENIAL_LIMIT,
      label: 'Mass land denial',
      count: counts.massLandDenial,
      limit: chosen >= limits.massLandDenialFromBracket ? null : 0,
    });
  if (counts.extraTurns > 0)
    uses.push({ key: EXTRA_TURNS_LIMIT, label: 'Extra turns', count: counts.extraTurns, limit: finite(extraTurnLimit(chosen, limits)) });
  return uses;
}

/**
 * A combo's minimum bracket under our rules: Spellbook's label, raised to `twoCardComboFromBracket` when it has two
 * pieces (cards, commanders and template slots all count; without the setting, the label alone). Collate stores the
 * same value; reading it here again keeps the rule while stored combos still carry the label alone.
 *
 * The deck's commander and two more cards are raised to `commanderComboFromBracket` (owner, 2026-12-30): the commander
 * is always at hand, so two cards make the combo. Spellbook leaves these to the table at brackets 1 to 3 and labels them
 * 1. As in its rule, only with a result that stands alone and no setup to arrange first. Collate raises the ones that
 * work with that commander alone, setup or not.
 */
export const comboMinBracket = (
  combo: Pick<ComboFacts, 'minBracket' | 'pieces' | 'templateNames'> &
    Partial<Pick<ComboFacts, 'withCommander' | 'results' | 'notableSetup'>>,
  rules: Pick<BracketRules, 'twoCardComboFromBracket' | 'commanderComboFromBracket'>,
): number => {
  const pieces = combo.pieces.length + combo.templateNames.length;
  if (pieces === TWO_CARD_COMBO_PIECES) return Math.max(combo.minBracket, rules.twoCardComboFromBracket ?? 1);
  const nearlyTwoCards =
    combo.withCommander && pieces === COMMANDER_COMBO_PIECES && (combo.results?.length ?? 0) > 0 && !combo.notableSetup;
  return nearlyTwoCards ? Math.max(combo.minBracket, rules.commanderComboFromBracket ?? 1) : combo.minBracket;
};

/** The cards the bracket rules watch (`bracket_cards()`). */
export interface BracketCards {
  massLandDenial: ReadonlySet<number>;
  extraTurns: ReadonlySet<number>;
  /** Cards per win role (`winRoutes.tagIds`); absent before the rules name any. */
  winRoles?: Partial<Record<WinRole, ReadonlySet<number>>>;
  /** Every card `cards.game_changer` flags: Scryfall's flags until our list is first imported (T141). */
  gameChangers?: ReadonlySet<number>;
  /** Each Game Changer's official category key (`game_changer_categories`), by card; absent: none known (T141). */
  gameChangerCategories?: ReadonlyMap<number, string>;
  /** Every official category, in its order, with its name. */
  categoryNames?: readonly { key: string; name: string }[];
  /**
   * Cards every deck runs whatever it is (`app_config.brackets.everyDeck`, owner, 2026-12-23), in order: Build takes them
   * first, and their power rate reads 0, since a card in every deck says nothing about one.
   */
  everyDeck?: readonly number[];
}

/** What `bracket_cards()` returns. */
export interface BracketCardsRow {
  massLandDenial?: number[];
  extraTurns?: number[];
  winRoles?: Partial<Record<string, number[]>>;
  gameChangers?: number[];
  gameChangerCategories?: { card_id: number; category_key: string }[];
  gameChangerCategoryNames?: { key: string; name: string }[];
  everyDeck?: number[];
}

/** `bracket_cards()` as sets and a map; a role the rules don't know is dropped. */
export function bracketCardsFrom(row: BracketCardsRow): BracketCards {
  const roles = row.winRoles ?? {};
  return {
    massLandDenial: new Set(row.massLandDenial ?? []),
    extraTurns: new Set(row.extraTurns ?? []),
    winRoles: Object.fromEntries(WIN_ROLES.flatMap((role) => (roles[role] ? [[role, new Set(roles[role])]] : []))),
    gameChangers: new Set(row.gameChangers ?? []),
    gameChangerCategories: new Map((row.gameChangerCategories ?? []).map((g) => [g.card_id, g.category_key])),
    categoryNames: row.gameChangerCategoryNames ?? [],
    everyDeck: row.everyDeck ?? [],
  };
}

/** Commander Spellbook's page for a combo. */
export const SPELLBOOK_COMBO_URL = 'https://commanderspellbook.com/combo/';
export const comboUrl = (variantId: string): string => `${SPELLBOOK_COMBO_URL}${variantId}/`;

/** A combo as `serving_deck_combos` reads it for a deck. */
export interface ComboFacts {
  variantId: string;
  /** Every named piece, ascending. */
  pieces: readonly number[];
  minBracket: number;
  results: readonly string[];
  contextualResults: readonly string[];
  /** Pieces Spellbook names by template, which nothing here can check. */
  templateNames: readonly string[];
  /** Spellbook lists setup beyond the pieces and an ordinary board (`winRoutes.setupFreeLines`); absent: none known. */
  notableSetup?: boolean;
  /** One of its pieces is a commander of the deck it was read for (`forCommanders`); absent: not known to be. */
  withCommander?: boolean;
  /** The one named piece the deck lacks; null when it holds every one. */
  missing: number | null;
}

/** A combo as a deck with these commanders holds it, for `comboMinBracket`. */
export const forCommanders = <C extends ComboFacts>(combo: C, commanders: ReadonlySet<number>): C =>
  combo.pieces.some((id) => commanders.has(id)) ? { ...combo, withCommander: true } : combo;

/** Complete and checkable: the deck holds every named piece and there is no template piece to match by hand. */
export const isCheckedComplete = (combo: ComboFacts): boolean => combo.missing === null && combo.templateNames.length === 0;

/** A combo's minimum bracket, kept inside 1–5. */
const asBracket = (n: number): Bracket => Math.min(5, Math.max(1, Math.round(n))) as Bracket;

/**
 * A combo as the contract shows it, its minimum bracket under our rules. `weigh` (`resultWeigher` of the combo
 * settings) puts its standalone results best first, ties in Spellbook's order, so the first result is the one to show;
 * contextual results follow.
 */
export function comboRef(
  combo: ComboFacts,
  rules: Pick<BracketRules, 'twoCardComboFromBracket' | 'commanderComboFromBracket'>,
  weigh?: (result: string) => number,
): ComboRef {
  const standalone = weigh ? [...combo.results].sort((a, b) => weigh(b) - weigh(a)) : [...combo.results];
  return {
    id: combo.variantId,
    url: comboUrl(combo.variantId),
    results: [...standalone, ...combo.contextualResults],
    minBracket: asBracket(comboMinBracket(combo, rules)),
  };
}

export function deckCombo(
  combo: ComboFacts,
  rules: Pick<BracketRules, 'twoCardComboFromBracket' | 'commanderComboFromBracket'>,
  weigh?: (result: string) => number,
): DeckCombo {
  return { ...comboRef(combo, rules, weigh), pieceIds: combo.pieces.map((id) => id as CardId), alsoNeeded: [...combo.templateNames] };
}

/** Whether a complete combo takes infinite turns. */
export const isExtraTurnLoop = (combo: ComboFacts, rules: BracketRules): boolean =>
  [...combo.results, ...combo.contextualResults].some((r) => rules.extraTurnLoopResults.includes(r));

/** What the estimate reads from a deck: its cards (commanders included) and the combos it holds. */
export function bracketSignals(
  cardIds: readonly number[],
  isGameChanger: (cardId: number) => boolean,
  cards: BracketCards,
  combos: readonly ComboFacts[],
  rules: BracketRules,
): BracketSignals {
  const ids = [...new Set(cardIds)];
  const complete = combos.filter(isCheckedComplete);
  const comboBracket = complete.reduce<number | null>((max, c) => Math.max(max ?? 0, comboMinBracket(c, rules)), null);
  const gameChangerIds = ids.filter(isGameChanger);
  const gameChangerCategoryIds: Record<string, CardId[]> = {};
  for (const id of gameChangerIds) {
    const category = cards.gameChangerCategories?.get(id);
    if (category) (gameChangerCategoryIds[category] ??= []).push(id as CardId);
  }
  return {
    powerBracket: null,
    competitiveShare: null,
    liftIds: [],
    gameChangerCount: gameChangerIds.length,
    gameChangerCategoryIds,
    massLandDenialIds: ids.filter((id) => cards.massLandDenial.has(id)).map((id) => id as CardId),
    extraTurnIds: ids.filter((id) => cards.extraTurns.has(id)).map((id) => id as CardId),
    comboBracket: comboBracket === null ? null : asBracket(comboBracket),
    extraTurnLoop: complete.some((c) => isExtraTurnLoop(c, rules)),
  };
}

/** Whether a deck with these signals fits a bracket under every rule. */
export function fitsBracket(signals: BracketSignals, bracket: Bracket, rules: BracketRules): boolean {
  return (
    (signals.powerBracket ?? 2) <= Math.max(2, bracket) &&
    signals.gameChangerCount <= gameChangerLimit(bracket, rules) &&
    Object.entries(signals.gameChangerCategoryIds).every(([category, ids]) => ids.length <= categoryLimit(category, bracket, rules)) &&
    (signals.massLandDenialIds.length === 0 || massLandDenialAllowed(bracket, rules)) &&
    signals.extraTurnIds.length <= extraTurnLimit(bracket, rules) &&
    (!signals.extraTurnLoop || bracket >= rules.extraTurnLoopFromBracket) &&
    (signals.comboBracket ?? 1) <= bracket
  );
}

/** Corpus grouping always calls this with rules-only signals. */
export function estimateBracket(signals: BracketSignals, rules: BracketRules): Bracket {
  const rulesOnly = { ...signals, powerBracket: null };
  const floor = RULES_BRACKETS.find((b) => fitsBracket(rulesOnly, b, rules)) ?? HIGHEST_RULES_ESTIMATE;
  return Math.max(floor, signals.powerBracket ?? 2) as Bracket;
}

/**
 * Whether a deck plays under the bracket asked. Only a power reading can say so: the rules set limits, never a floor,
 * so without power data (no cut points, or no cEDH rates yet) a deck within the limits is never under. Bracket 5 has a
 * floor only for tournament play (`competitive`): Unlimited without the switch is never under.
 */
export function underBracket(
  estimate: Bracket,
  chosen: Bracket,
  signals: Pick<BracketSignals, 'powerBracket'>,
  competitive: boolean | undefined,
): boolean {
  if (chosen >= CEDH_BRACKET && !isTournament(chosen, competitive)) return false;
  return signals.powerBracket != null && estimate < chosen;
}

/** A collated combo (`corpus.spellbook_combos`): its named pieces and the ones that must be a commander. */
export interface CorpusCombo extends Omit<ComboFacts, 'missing'> {
  commanderPieces: readonly number[];
}

/** A collated combo as a whole deck holds it: every named piece present, none missing. */
export type IndexedCombo = ComboFacts & { commanderPieces: readonly number[] };

/** Every collated combo under each of its named pieces. */
export type ComboIndex = ReadonlyMap<number, readonly IndexedCombo[]>;

export function comboIndex(combos: Iterable<CorpusCombo>): ComboIndex {
  const index = new Map<number, IndexedCombo[]>();
  for (const c of combos) {
    const combo: IndexedCombo = { ...c, missing: null };
    for (const id of new Set(c.pieces)) {
      const list = index.get(id);
      if (list) list.push(combo);
      else index.set(id, [combo]);
    }
  }
  return index;
}

/**
 * Our estimate of a whole deck's bracket from every signal: Game Changers, mass land denial, extra turns and the combos
 * it completes (every named piece in the deck, the commander pieces among its commanders). The precompute tally and the
 * evaluations share it, so a band means the same deck everywhere.
 */
export function deckBracket(
  cardIds: readonly number[],
  commanderIds: readonly number[],
  index: ComboIndex,
  isGameChanger: (cardId: number) => boolean,
  cards: BracketCards,
  rules: BracketRules,
): Bracket {
  const ids = new Set([...commanderIds, ...cardIds]);
  const commanders = new Set(commanderIds);
  const combos = new Map<string, ComboFacts>();
  for (const id of ids) {
    for (const c of index.get(id) ?? []) {
      if (!combos.has(c.variantId) && c.pieces.every((p) => ids.has(p)) && c.commanderPieces.every((p) => commanders.has(p)))
        combos.set(c.variantId, forCommanders(c, commanders));
    }
  }
  return estimateBracket(bracketSignals([...ids], isGameChanger, cards, [...combos.values()], rules), rules);
}

// ---------------------------------------------------------------------------------------------------------------------
// The power reading (T139): how close a deck's cards come to tournament play, beside what the rules say.

/** The groups the power reading places a deck in, lowest first: our rules' 2, 3 and 4, and tournament play (TopDeck) for 5. */
export const POWER_GROUPS = [2, 3, 4, 5] as const satisfies readonly Bracket[];
export type PowerGroup = (typeof POWER_GROUPS)[number];

/** Each group's cut point: the competitive share a deck reaches to read as that group; null for a group with no decks. */
export type PowerCuts = Readonly<Record<PowerGroup, number | null>>;

/**
 * Each card's cEDH rate: the tournament (TopDeck) decks running it over those whose colour identity covers it. A card
 * whose identity `identityOf` doesn't know is left out.
 */
export function cedhRates(
  decks: Iterable<{ identity: number; cardIds: readonly number[] }>,
  identityOf: (cardId: number) => number | undefined,
): Map<number, number> {
  const decksByIdentity = new Map<number, number>();
  const decksWith = new Map<number, number>();
  for (const deck of decks) {
    decksByIdentity.set(deck.identity, (decksByIdentity.get(deck.identity) ?? 0) + 1);
    for (const id of new Set(deck.cardIds)) decksWith.set(id, (decksWith.get(id) ?? 0) + 1);
  }
  // At most 32 identities: each card's covering decks are a sum over them, memoised per card identity.
  const covering = new Map<number, number>();
  const coveringOf = (identity: number) => {
    let n = covering.get(identity);
    if (n === undefined) {
      n = 0;
      for (const [deckIdentity, count] of decksByIdentity) if (fitsIdentity(identity, deckIdentity)) n += count;
      covering.set(identity, n);
    }
    return n;
  };
  const rates = new Map<number, number>();
  for (const [id, n] of decksWith) {
    const identity = identityOf(id);
    if (identity === undefined) continue;
    const of = coveringOf(identity);
    // A card off its deck's colours (a data slip) can't lift its rate past every deck.
    if (of > 0) rates.set(id, Math.min(1, n / of));
  }
  return rates;
}

/** A deck's competitive share: the mean cEDH rate of its nonland cards (pass those only); 0 for none. */
export function competitiveShare(nonlandIds: readonly number[], cedhRate: (cardId: number) => number): number {
  if (nonlandIds.length === 0) return 0;
  let sum = 0;
  for (const id of nonlandIds) sum += cedhRate(id);
  return sum / nonlandIds.length;
}

const medianOf = (xs: readonly number[]): number | null => {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/**
 * The cut points from the corpus, never by hand: the median competitive share of the decks our rules place in 2, 3 and
 * 4, and of the tournament decks for 5.
 */
export function powerCutsFrom(shares: Readonly<Record<PowerGroup, readonly number[]>>): PowerCuts {
  return { 2: medianOf(shares[2]), 3: medianOf(shares[3]), 4: medianOf(shares[4]), 5: medianOf(shares[5]) };
}

/** The power reading: the highest group whose cut the share reaches, or the lowest group when it reaches none. */
export function powerBracket(share: number, cuts: PowerCuts): PowerGroup {
  for (let i = POWER_GROUPS.length - 1; i > 0; i--) {
    const group = POWER_GROUPS[i]!;
    const cut = cuts[group];
    if (cut !== null && share >= cut) return group;
  }
  return POWER_GROUPS[0];
}

/**
 * The bands our estimate places a counted deck in, lowest first: 1–2, 3 and 4–5. Their counts sum to the decks behind
 * a rate (decks_with, deck_count).
 */
export const COUNTED_BANDS = ['low', 'mid', 'high'] as const;
export type CountedBand = (typeof COUNTED_BANDS)[number];
/**
 * Every band a count is kept in: the counted bands, then `cedh`, the tournament (TopDeck) decks alone (T139). TopDeck
 * decks count in `cedh` whether or not the corpus counts them, so `cedh` sits beside the counted bands and never adds
 * to their total.
 */
export const BRACKET_BANDS = [...COUNTED_BANDS, 'cedh'] as const;
export type BracketBand = (typeof BRACKET_BANDS)[number];
/** Where the cEDH group sits in a band array (`BRACKET_BANDS` order). */
export const CEDH_BAND_INDEX = BRACKET_BANDS.indexOf('cedh');
/** Brackets up to this one share the low band (1 and 2 have few decks apart). */
const LOW_BAND_MAX_BRACKET = 2;
/**
 * The one bracket of the middle band. Not the app's default bracket (`DEFAULT_START_BRACKET`, apps/web): that is a
 * product choice for a new player, this is how counts are grouped; both are 3 today without one deciding the other.
 */
export const MID_BAND_BRACKET = 3;
/** The bracket whose asked band is `cedh`: tournament play. */
export const CEDH_BRACKET: Bracket = 5;

/** The counted band a deck of this bracket is placed in. A deck reaches `cedh` by its source only, never by an estimate. */
export const bandOf = (bracket: number): CountedBand =>
  bracket <= LOW_BAND_MAX_BRACKET ? 'low' : bracket === MID_BAND_BRACKET ? 'mid' : 'high';

/**
 * Tournament play (v49): bracket 5 with the Tournament (cEDH) switch on. Only then does a request read tournament play
 * rates, aim at a tournament power target and say a deck is under 5. Off, bracket 5 is Unlimited: the high group's rates.
 */
export const isTournament = (bracket: number, competitive: boolean | undefined): boolean => bracket >= CEDH_BRACKET && competitive === true;

/** The band a request reads its rates from: `cedh` for tournament play (`isTournament`), else the counted band. */
export const askedBandOf = (bracket: number, competitive: boolean | undefined): BracketBand =>
  isTournament(bracket, competitive) ? 'cedh' : bandOf(bracket);

/** The first excluded group. Bracket 1 shares the lowest measured band. */
export function powerCeiling(chosen: Bracket, cuts: PowerCuts): number {
  return chosen === CEDH_BRACKET ? Infinity : (cuts[(Math.max(2, chosen) + 1) as PowerGroup] ?? Infinity);
}

export function withinPower(before: number, after: number, ceiling: number) {
  return after < ceiling || after < before;
}

export function readPower(
  signals: BracketSignals,
  spells: readonly number[],
  cuts: PowerCuts,
  rate: (id: number) => number,
): BracketSignals {
  const share = competitiveShare(spells, rate);
  return {
    ...signals,
    powerBracket: powerBracket(share, cuts),
    competitiveShare: share,
    power: { cuts, rates: Object.fromEntries(spells.map((id) => [id, rate(id)])) },
  };
}

export interface PowerCard {
  rate: number;
  identity: number;
  gameChanger: boolean;
  legal: boolean;
  land: boolean;
}
export type PowerCatalog = ReadonlyMap<number, PowerCard>;

/**
 * Whether a card may join the deck at the bracket chosen: legal, inside the commanders' colours, within every limit and
 * the power ceiling. `out`, a card a swap takes out, leaves first, so a swap within a category at its cap passes. A deck
 * already over a limit may still swap one of its cards for another of the same kind, never add to it. `alsoAdding`:
 * cards taken in together with this one (lifts), counted toward the limits and the combos; the power reading is left to
 * the rebuild that checks them as a whole.
 */
export function changeGuard(
  main: readonly number[],
  commanders: readonly number[],
  chosen: Bracket,
  facts: { rules: BracketRules; cards: BracketCards; combos: readonly ComboFacts[]; catalog?: PowerCatalog },
  out?: number,
): (id: number, alsoAdding?: readonly number[]) => boolean {
  const { catalog, rules, cards, combos } = facts;
  const mask = commanders.reduce((bits, id) => bits | (catalog?.get(id)?.identity ?? 0), 0);
  const knownColors = commanders.length > 0 && commanders.every((id) => catalog?.has(id));
  const before = [...main, ...commanders];
  const after = [...before];
  if (out !== undefined && main.includes(out)) after.splice(after.indexOf(out), 1);
  const held = new Set(after);
  const rate = (id: number) => catalog?.get(id)?.rate ?? 0;
  const spells = (ids: number[]) => ids.filter((id) => !catalog?.get(id)?.land);
  const share = competitiveShare(spells([...main]), rate);
  const remaining = spells(after.slice(0, after.length - commanders.length));
  const sum = remaining.reduce((total, id) => total + rate(id), 0);
  const ceiling = rules.powerCuts ? powerCeiling(chosen, rules.powerCuts) : Infinity;
  // `cards.game_changer` decides, read from the bracket cards, so it holds with no power catalog and before our list is
  // first imported; the catalog and the list carry the same flag.
  const categoryOf = (id: number) => cards.gameChangerCategories?.get(id);
  const gc = (id: number) =>
    (cards.gameChangers?.has(id) ?? false) || (catalog?.get(id)?.gameChanger ?? false) || (cards.gameChangerCategories?.has(id) ?? false);
  const turns = (id: number) => cards.extraTurns.has(id);
  /** The limited kinds a card is of: Game Changer, extra turns, its category. */
  const kindsOf = (id: number) => {
    const kinds: string[] = [];
    if (gc(id)) kinds.push(GAME_CHANGERS_LIMIT);
    if (turns(id)) kinds.push(EXTRA_TURNS_LIMIT);
    const category = categoryOf(id);
    if (category) kinds.push(`category:${category}`);
    return kinds;
  };
  /** Cards of each kind the deck holds, before the swap and after it. */
  const tally = (ids: readonly number[]) => {
    const counts = new Map<string, number>();
    for (const id of ids) for (const kind of kindsOf(id)) counts.set(kind, (counts.get(kind) ?? 0) + 1);
    return counts;
  };
  const beforeCounts = tally(before),
    afterCounts = tally(after);
  /** Room for one more card of a kind: below the limit after the swap, or below what the deck held before it. */
  const room = (kind: string, limit: number, alsoAdding: readonly number[]) =>
    (afterCounts.get(kind) ?? 0) + alsoAdding.filter((x) => kindsOf(x).includes(kind)).length <
    Math.max(beforeCounts.get(kind) ?? 0, limit);
  const overCombos = combos.filter(
    (c) =>
      c.templateNames.length === 0 &&
      (comboMinBracket(c, rules) > chosen || (chosen < rules.extraTurnLoopFromBracket && isExtraTurnLoop(c, rules))),
  );
  const banned = new Set<number>();
  for (const c of overCombos) {
    const missing = c.pieces.filter((p) => !held.has(p));
    if (missing.length === 1) banned.add(missing[0]!);
  }
  return (id: number, alsoAdding: readonly number[] = []) => {
    const candidate = catalog?.get(id);
    if (candidate && (!candidate.legal || (knownColors && (candidate.identity & ~mask) !== 0))) return false;
    if (banned.has(id) || (!massLandDenialAllowed(chosen, rules) && cards.massLandDenial.has(id))) return false;
    if (gc(id) && !room(GAME_CHANGERS_LIMIT, gameChangerLimit(chosen, rules), alsoAdding)) return false;
    const category = categoryOf(id);
    if (category && !room(`category:${category}`, categoryLimit(category, chosen, rules), alsoAdding)) return false;
    if (turns(id) && !room(EXTRA_TURNS_LIMIT, extraTurnLimit(chosen, rules), alsoAdding)) return false;
    if (
      alsoAdding.length > 0 &&
      overCombos.some((c) => c.pieces.includes(id) && c.pieces.every((p) => p === id || held.has(p) || alsoAdding.includes(p)))
    )
      return false;
    if (!catalog || !rules.powerCuts) return true;
    const next = catalog.get(id)?.land ? (remaining.length ? sum / remaining.length : 0) : (sum + rate(id)) / (remaining.length + 1);
    return withinPower(share, next, ceiling) || (share === next && out === undefined && catalog.get(id)?.land === true);
  };
}

/**
 * Where a lift list aims: the bracket's power window, [target, ceiling), and the power rates of the deck's nonland cards
 * now, which the lifts replace.
 */
export interface LiftAim {
  spellRates: readonly number[];
  target: number;
  ceiling: number;
}

/**
 * Rank missing improvements, owned first, and take them while they fit together: `allowed` sees the cards taken so far,
 * so the lifts as a set stay within every limit (`changeGuard`'s `alsoAdding`). Ownership is a preference, never a
 * claim of availability.
 *
 * With an `aim`, the list is sized to the window rather than filled to `MAX_LIFT_CARDS`: each lift is read as taking the
 * place of the deck's lowest-rated spell, a card that would carry the projected share to the ceiling is passed over for
 * a milder one, and the list stops once the share reaches the middle of the window (the target itself when there is no
 * ceiling). A window can be narrower than one strong card (hosted's bracket 3, 2026-12), so ten strong lifts at once
 * overshoot it; the rebuild that checks the offer still has the last word.
 */
export function liftCards(
  catalog: PowerCatalog,
  held: ReadonlySet<number>,
  mask: number,
  share: number,
  allowed: (id: number, picked: readonly number[]) => boolean,
  owned: (id: number) => boolean = () => false,
  aim?: LiftAim,
): CardId[] {
  const ranked = [...catalog]
    .filter(([id, c]) => !held.has(id) && c.legal && !c.land && !(c.identity & ~mask) && c.rate > share)
    .sort(([a, x], [b, y]) => Number(owned(b)) - Number(owned(a)) || y.rate - x.rate || a - b);
  const aimAt = aim ? (Number.isFinite(aim.ceiling) ? (aim.target + aim.ceiling) / 2 : aim.target) : null;
  // The deck's spells, weakest first: the ones the lifts are read as replacing, in turn.
  const replaced = [...(aim?.spellRates ?? [])].sort((a, b) => a - b);
  let sum = replaced.reduce((total, rate) => total + rate, 0);
  let count = replaced.length;
  let projected = count ? sum / count : share;
  const picked: CardId[] = [];
  for (const [id, card] of ranked) {
    if (picked.length >= MAX_LIFT_CARDS || (aimAt !== null && projected >= aimAt)) break;
    const out = replaced[picked.length];
    const nextSum = sum - (out ?? 0) + card.rate;
    const nextCount = out === undefined ? count + 1 : count;
    const next = nextSum / nextCount;
    if (aim && next >= aim.ceiling) continue;
    if (!allowed(id, picked)) continue;
    picked.push(id as CardId);
    sum = nextSum;
    count = nextCount;
    projected = next;
  }
  return picked;
}
