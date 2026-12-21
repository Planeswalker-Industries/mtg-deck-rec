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

/** The creature types on a type line (after the dash). */
const creatureTypes = (typeLine: string): string[] => typeLine.split(' — ')[1]?.split(' ').filter(Boolean) ?? [];

/**
 * The ways to win a pool supports, from data only: Spellbook combos of at most `maxComboPieces` named pieces, needing
 * no notable setup, whose results end the game (combat results only with a creature to attack with), and combat or drain finishes made of the
 * cards Tagger puts in each win role (`winRoutes.tagIds`) once the board is wide enough. The board is the cards `onBoard`
 * accepts: Build passes the cards it holds plus a forecast of those it would take. A combo carries its result
 * weight (`scoring.combos.resultClasses`); a non-combo finish carries none, so strategy and card quality order it.
 * No rules: no routes.
 */
export function winRoutes(
  facts: Pick<DeckBracketFacts, 'rules' | 'cards'>,
  combos: readonly ComboFacts[],
  pool: readonly number[],
  type: (id: number) => string,
  settings: ScoringConfig['combos'],
  onBoard: (id: number) => boolean,
): (WinPlan & { weight: number })[] {
  const config = facts.rules.winRoutes;
  if (!config) return [];
  const patterns = routePatterns(config);
  const routes: (WinPlan & { weight: number })[] = [];
  const isCreature = (id: number) => /\bCreature\b/.test(type(id));
  const creatures = pool.filter((id) => onBoard(id) && isCreature(id));
  for (const c of combos) {
    // Setup Spellbook lists beyond the pieces can't be promised by a deck list.
    if (!c.pieces.length || c.pieces.length > config.maxComboPieces || c.notableSetup) continue;
    const attackers = creatures.some((id) => !c.pieces.includes(id)) || c.pieces.some(isCreature);
    const wins = c.results.filter((r) => matchesAny(patterns.win, r) || (attackers && matchesAny(patterns.combat, r)));
    if (!wins.length) continue;
    const best = wins.reduce((a, b) => (resultWeight(b, settings) > resultWeight(a, settings) ? b : a));
    routes.push({ kind: 'combo', pieces: [...c.pieces], weight: resultWeight(best, settings), reason: best });
  }
  if (creatures.length < config.wideBoardCreatures) return routes;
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
  // Death triggers need renewable fodder: a token engine already in the deck.
  if (engines.some(onBoard))
    for (const payoff of inRole('deathDrain'))
      for (const outlet of inRole('sacrificeOutlet'))
        if (outlet !== payoff)
          routes.push({
            kind: 'drain',
            pieces: [payoff, outlet],
            weight: 0,
            reason: 'Sacrifice expendable creatures repeatedly to drain opponents',
          });
  return routes;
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
