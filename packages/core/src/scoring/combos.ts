import {
  categoryLimit,
  comboMinBracket,
  extraTurnLimit,
  isCheckedComplete,
  isExtraTurnLoop,
  massLandDenialAllowed,
  type BracketCards,
  type BracketRules,
  type ComboFacts,
  type PowerCatalog,
  type WinRole,
} from '../formats/commander/bracket';
import type { Bracket } from '../contract';
import { SPELLBOOK_BRACKET_TAGS } from '../parse/commander-spellbook';
import type { ScoringConfig } from './config';
import { isFrontLand } from './curve';

/** What the bracket rules know about a deck (T060): the rules, the cards they watch, and the deck's combos. */
export interface DeckBracketFacts {
  catalog?: PowerCatalog;
  rules: BracketRules;
  cards: BracketCards;
  /** Complete combos, and for adds the ones the deck is one named card short of (`missing`). */
  combos: readonly ComboFacts[];
}

const compiled = new WeakMap<ScoringConfig['combos'], { pattern: RegExp; weight: number }[]>();

function classesOf(settings: ScoringConfig['combos']) {
  let classes = compiled.get(settings);
  if (!classes) {
    classes = settings.resultClasses.map((c) => ({ pattern: new RegExp(c.match, 'i'), weight: c.weight }));
    compiled.set(settings, classes);
  }
  return classes;
}

/**
 * How much a combo's results are worth: its best standalone result by the first class
 * that matches ("Win the game" over infinite mana, damage or turns over the rest), a contextual result below those.
 */
export function comboResultWeight(combo: Pick<ComboFacts, 'results' | 'contextualResults'>, settings: ScoringConfig['combos']): number {
  let best = combo.contextualResults.length > 0 ? settings.contextualWeight : 0;
  for (const result of combo.results) best = Math.max(best, resultWeight(result, settings));
  return best;
}

/** What one standalone result is worth: the first class it matches, or the standalone weight. */
export function resultWeight(result: string, settings: ScoringConfig['combos']): number {
  return classesOf(settings).find((c) => c.pattern.test(result))?.weight ?? settings.standaloneWeight;
}

/** Weighs results by the combo settings, for `comboRef` to put the one that matters most first. */
export const resultWeigher = (settings: ScoringConfig['combos']) => (result: string) => resultWeight(result, settings);

/** Whether a combo is over the line for a bracket: above its minimum, or an extra-turn loop the bracket forbids. */
export const overBracket = (combo: ComboFacts, bracket: Bracket, rules: BracketRules): boolean =>
  comboMinBracket(combo, rules) > bracket || (bracket < rules.extraTurnLoopFromBracket && isExtraTurnLoop(combo, rules));

/** The highest bracket Spellbook's own label puts a combo in; collate leaves out a combo whose label it doesn't know. */
const TOP_LABEL_BRACKET = Math.max(...Object.values(SPELLBOOK_BRACKET_TAGS).map((tag) => tag.bracket ?? 0));

/** Whether a bracket forbids any combo at all. When not, `overBracket` is false for every one: no need to read them. */
export const forbidsCombos = (
  bracket: Bracket,
  rules: Pick<BracketRules, 'twoCardComboFromBracket' | 'extraTurnLoopFromBracket'>,
): boolean => bracket < Math.max(TOP_LABEL_BRACKET, rules.twoCardComboFromBracket ?? 0, rules.extraTurnLoopFromBracket);

/** The cards a bracket keeps out of suggestions: mass land denial below the bracket that allows it (a hard rule). */
export function bracketExclusions(facts: DeckBracketFacts | null | undefined, bracket: Bracket): ReadonlySet<number> {
  if (!facts || massLandDenialAllowed(bracket, facts.rules)) return new Set();
  return facts.cards.massLandDenial;
}

/** Per card of the deck, what the bracket rules say about it, for cuts. */
export interface CutBracketMarks {
  massLandDenial: boolean;
  extraTurn: boolean;
  overBracketCombo: boolean;
  extraTurnLoop: boolean;
  comboPiece: boolean;
  /** The card's Game Changer category, when it has one. */
  gameChangerCategory?: string;
}

/** Marks for the deck's cards: over-bracket combo pieces, loop pieces and allowed combo pieces (commanders never). */
export function cutBracketMarks(facts: DeckBracketFacts, bracket: Bracket, commanderIds: readonly number[]) {
  const commanders = new Set(commanderIds);
  const complete = facts.combos.filter(isCheckedComplete);
  const piecesOf = (combos: readonly ComboFacts[]) => new Set(combos.flatMap((c) => c.pieces).filter((id) => !commanders.has(id)));
  const loops = bracket < facts.rules.extraTurnLoopFromBracket ? complete.filter((c) => isExtraTurnLoop(c, facts.rules)) : [];
  const loopPieces = piecesOf(loops);
  const overPieces = piecesOf(complete.filter((c) => comboMinBracket(c, facts.rules) > bracket));
  const allowedPieces = piecesOf(complete.filter((c) => !overBracket(c, bracket, facts.rules)));
  return {
    options: {
      massLandDenialAllowed: massLandDenialAllowed(bracket, facts.rules),
      extraTurnLimit: extraTurnLimit(bracket, facts.rules),
      categoryLimit: (category: string) => categoryLimit(category, bracket, facts.rules),
    },
    marks: (cardId: number): CutBracketMarks => ({
      ...(facts.cards.gameChangerCategories?.has(cardId) ? { gameChangerCategory: facts.cards.gameChangerCategories.get(cardId)! } : {}),
      massLandDenial: facts.cards.massLandDenial.has(cardId),
      extraTurn: facts.cards.extraTurns.has(cardId),
      overBracketCombo: overPieces.has(cardId),
      extraTurnLoop: loopPieces.has(cardId),
      comboPiece: allowedPieces.has(cardId),
    }),
  };
}

export interface WinPlan {
  kind: 'combo' | 'combat' | 'drain' | 'none';
  pieces: number[];
  reason: string;
}

type WinRoutes = NonNullable<BracketRules['winRoutes']>;

const compiledRoutes = new WeakMap<WinRoutes, { win: RegExp[]; combat: RegExp[]; support: Record<'combat' | 'drain', RegExp[]> }>();

function routePatterns(settings: WinRoutes) {
  let patterns = compiledRoutes.get(settings);
  if (!patterns) {
    const compile = (sources: readonly string[]) => sources.map((source) => new RegExp(source, 'i'));
    patterns = {
      win: compile(settings.comboWinResults),
      combat: compile(settings.combatResults),
      support: { combat: compile(settings.supportResults.combat), drain: compile(settings.supportResults.drain) },
    };
    compiledRoutes.set(settings, patterns);
  }
  return patterns;
}

const matchesAny = (patterns: readonly RegExp[], result: string) => patterns.some((p) => p.test(result));

export const isCreatureLine = (typeLine: string) => /\bCreature\b/.test(typeLine);

/** The creature types on a type line (after the dash). */
const creatureTypes = (typeLine: string): string[] => typeLine.split(' — ')[1]?.split(' ').filter(Boolean) ?? [];

/**
 * The win route a combo makes, or null: at most `maxComboPieces` named pieces, needing no notable setup, with a result
 * that ends the game (a combat result only with a creature to attack with: a piece, or a held creature that isn't one).
 * It carries its best winning result's weight (`scoring.combos.resultClasses`).
 */
export function comboWinRoute(
  combo: ComboFacts,
  rules: BracketRules,
  settings: ScoringConfig['combos'],
  isCreature: (id: number) => boolean,
  heldCreatures: readonly number[],
): (WinPlan & { weight: number }) | null {
  const config = rules.winRoutes;
  if (!config) return null;
  // Setup beyond the pieces and an ordinary board (`winRoutes.setupFreeLines`) can't be promised by a deck list.
  if (!combo.pieces.length || combo.pieces.length > config.maxComboPieces || combo.notableSetup) return null;
  const patterns = routePatterns(config);
  const attackers = heldCreatures.some((id) => !combo.pieces.includes(id)) || combo.pieces.some(isCreature);
  const wins = combo.results.filter((r) => matchesAny(patterns.win, r) || (attackers && matchesAny(patterns.combat, r)));
  if (!wins.length) return null;
  const best = wins.reduce((a, b) => (resultWeight(b, settings) > resultWeight(a, settings) ? b : a));
  return { kind: 'combo', pieces: [...combo.pieces], weight: resultWeight(best, settings), reason: best };
}

/**
 * The board a deck is headed for (T130), for a route chosen before the deck is filled: the creatures that count toward
 * a wide board when more than the held ones, and the token engine a death drain takes as a third piece when none is held.
 */
export interface ProjectedBoard {
  /**
   * The creatures the deck is headed for: Deck stats' creature target, capped by the creatures the deck holds or may
   * still take within its bracket and budget; 0 for no target.
   */
  creatures: number;
  /** The best of these token engines to add to a death drain, or undefined when none may go in. */
  engine: (candidates: readonly number[]) => number | undefined;
}

/**
 * The ways to win a pool supports, from data only: Spellbook combos making a win route (`comboWinRoute`), and combat or
 * drain finishes made of the cards Tagger puts in each win role (`winRoutes.tagIds`) once the board is wide enough. A
 * combo carries its result weight; a non-combo finish carries none, so strategy and card quality order it. The board is
 * the held creatures, or with `board` the larger of those and its projection; shared creature types read the held ones
 * either way. No rules: no routes.
 */
export function winRoutes(
  facts: Pick<DeckBracketFacts, 'rules' | 'cards'>,
  combos: readonly ComboFacts[],
  pool: readonly number[],
  type: (id: number) => string,
  settings: ScoringConfig['combos'],
  held: (id: number) => boolean,
  board?: ProjectedBoard,
): (WinPlan & { weight: number })[] {
  const config = facts.rules.winRoutes;
  if (!config) return [];
  const routes: (WinPlan & { weight: number })[] = [];
  const isCreature = (id: number) => isCreatureLine(type(id));
  const creatures = pool.filter((id) => held(id) && isCreature(id));
  for (const c of combos) {
    const route = comboWinRoute(c, facts.rules, settings, isCreature, creatures);
    if (route) routes.push(route);
  }
  const projected = board?.creatures ?? 0;
  if (Math.max(creatures.length, projected) < config.wideBoardCreatures) return routes;
  // A finish is built from spells: a land in a role (a utility land) doesn't carry the win.
  const inRole = (role: WinRole) => {
    const ids = facts.cards.winRoles?.[role];
    return ids ? pool.filter((id) => ids.has(id) && !isFrontLand(type(id))) : [];
  };
  const typeCounts = new Map<string, number>();
  for (const id of creatures) for (const t of creatureTypes(type(id))) typeCounts.set(t, (typeCounts.get(t) ?? 0) + 1);
  const sharedType = [...typeCounts.values()].some((n) => n >= config.sharedTypeMinimum);
  for (const id of inRole('overrun'))
    routes.push({ kind: 'combat', pieces: [id], weight: 0, reason: 'Build a wide attacking board and amplify combat damage' });
  if (sharedType)
    for (const id of inRole('typalPayoff'))
      routes.push({ kind: 'combat', pieces: [id], weight: 0, reason: 'Build a wide attacking board with a shared creature type' });
  const engines = inRole('tokenEngine');
  for (const engine of engines)
    for (const payoff of inRole('tokenDamage'))
      if (payoff !== engine)
        routes.push({
          kind: 'drain',
          pieces: [engine, payoff],
          weight: 0,
          reason: 'Create waves of tokens that damage each opponent on entry',
        });
  // Death triggers need renewable fodder: a token engine already in the deck, or with a projected board the best one
  // that may go in, as a third piece of the unit.
  const engineHeld = engines.some(held);
  if (engineHeld || board)
    for (const payoff of inRole('deathDrain'))
      for (const outlet of inRole('sacrificeOutlet')) {
        if (outlet === payoff) continue;
        const engine = engineHeld ? undefined : board?.engine(engines.filter((id) => id !== payoff && id !== outlet));
        if (!engineHeld && engine === undefined) continue;
        routes.push({
          kind: 'drain',
          pieces: engine === undefined ? [payoff, outlet] : [payoff, outlet, engine],
          weight: 0,
          reason: 'Sacrifice expendable creatures repeatedly to drain opponents',
        });
      }
  return routes;
}

/**
 * The combos Build places as units beyond the win route (T130): each that makes a win route itself (`comboWinRoute`), or
 * that feeds the reserved combat or drain finish (`supportsFinish`) within the same piece and setup limits, with the
 * weight the win route ranks it by. No rules: none.
 */
export function comboUnits(
  facts: Pick<DeckBracketFacts, 'rules'>,
  combos: readonly ComboFacts[],
  pool: readonly number[],
  type: (id: number) => string,
  settings: ScoringConfig['combos'],
  held: (id: number) => boolean,
  finish: WinPlan['kind'] | undefined,
): (WinPlan & { weight: number })[] {
  const config = facts.rules.winRoutes;
  if (!config) return [];
  const isCreature = (id: number) => isCreatureLine(type(id));
  const creatures = pool.filter((id) => held(id) && isCreature(id));
  const feeds = finish === 'combat' || finish === 'drain' ? routePatterns(config).support[finish] : null;
  return combos.flatMap((c): (WinPlan & { weight: number })[] => {
    const route = comboWinRoute(c, facts.rules, settings, isCreature, creatures);
    if (route) return [route];
    if (!feeds || !c.pieces.length || c.pieces.length > config.maxComboPieces || c.notableSetup) return [];
    const fed = c.results.find((r) => matchesAny(feeds, r));
    return fed ? [{ kind: 'combo', pieces: [...c.pieces], weight: comboResultWeight(c, settings), reason: fed }] : [];
  });
}

/**
 * Whether a loop that shares no piece with a combat or drain finish still feeds it (`winRoutes.supportResults`), so it
 * may join that finish at 4. No rules: every loop does.
 */
export function supportsFinish(combo: Pick<ComboFacts, 'results'>, kind: 'combat' | 'drain', rules: BracketRules): boolean {
  if (!rules.winRoutes) return true;
  const support = routePatterns(rules.winRoutes).support[kind];
  return combo.results.some((r) => matchesAny(support, r));
}
