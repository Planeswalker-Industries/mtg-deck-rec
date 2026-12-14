import {
  extraTurnLimit,
  isCheckedComplete,
  isExtraTurnLoop,
  massLandDenialAllowed,
  type BracketCards,
  type BracketRules,
  type ComboFacts,
} from '../formats/commander/bracket';
import type { Bracket } from '../contract';
import type { ScoringConfig } from './config';

/** What the bracket rules know about a deck (T060): the rules, the cards they watch, and the deck's combos. */
export interface DeckBracketFacts {
  catalog?: import('../formats/commander/bracket').PowerCatalog;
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
  combo.minBracket > bracket || (bracket < rules.extraTurnLoopFromBracket && isExtraTurnLoop(combo, rules));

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
}

/** Marks for the deck's cards: over-bracket combo pieces, loop pieces and allowed combo pieces (commanders never). */
export function cutBracketMarks(facts: DeckBracketFacts, bracket: Bracket, commanderIds: readonly number[]) {
  const commanders = new Set(commanderIds);
  const complete = facts.combos.filter(isCheckedComplete);
  const piecesOf = (combos: readonly ComboFacts[]) => new Set(combos.flatMap((c) => c.pieces).filter((id) => !commanders.has(id)));
  const loops = bracket < facts.rules.extraTurnLoopFromBracket ? complete.filter((c) => isExtraTurnLoop(c, facts.rules)) : [];
  const loopPieces = piecesOf(loops);
  const overPieces = piecesOf(complete.filter((c) => c.minBracket > bracket));
  const allowedPieces = piecesOf(complete.filter((c) => !overBracket(c, bracket, facts.rules)));
  return {
    options: { massLandDenialAllowed: massLandDenialAllowed(bracket, facts.rules), extraTurnLimit: extraTurnLimit(bracket, facts.rules) },
    marks: (cardId: number): CutBracketMarks => ({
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

/** Named pieces alone cannot prove a board state. Only use standalone outcomes,
 * and keep any setup a player still needs visible alongside the line. */
export function winRoutes(
  combos: readonly ComboFacts[],
  pool: readonly number[],
  name: (id: number) => string,
  type: (id: number) => string,
  settings: ScoringConfig['combos'],
  held: (id: number) => boolean,
) {
  const routes: (WinPlan & { weight: number })[] = [];
  const creatures = pool.filter((id) => held(id) && /\bCreature\b/.test(type(id)));
  const payoffs = pool.filter((id) => ['Impact Tremors', 'Purphoros, God of the Forge', 'Witty Roastmaster'].includes(name(id)));
  const outlets = pool.filter((id) => ['Walking Ballista', 'Goblin Cannon'].includes(name(id)));
  const present = (pattern: RegExp) => pool.some((id) => held(id) && pattern.test(name(id)));
  for (const c of combos) {
    if (!c.pieces.length || c.pieces.length > 3) continue;
    const has = (card: string) => c.pieces.some((id) => name(id) === card);
    // Basics are split later. Neither a basic-free library nor singleton
    // names across the mana base can be promised here.
    if (has('Hermit Druid') || has('Tainted Pact') || has("Maze's End")) continue;
    if (has('Karn, the Great Creator') && has('Aetherflux Reservoir')) continue; // Animation alone does not grant lifelink.
    if (has('Hullbreaker Horror') && !present(/^(Sol Ring|Mana Vault|Grim Monolith)$/)) continue;
    if (has('Tidespout Tyrant') && has('Sol Ring') && !present(/^(Lotus Petal|Mox Amber|Mox Opal|Chrome Mox|Ornithopter|Memnite)$/))
      continue;
    if (
      has('Isochron Scepter') &&
      has('Dramatic Reversal') &&
      pool.filter((id) => held(id) && /^(Sol Ring|Mana Vault|Grim Monolith|Arcane Signet|Fellwar Stone|Talisman of .*)$/.test(name(id)))
        .length < 3
    )
      continue;
    if (has('Auriok Salvagers') && has("Lion's Eye Diamond") && !present(/^(Walking Ballista|Goblin Cannon)$/)) continue;
    for (const result of c.results) {
      const weight = resultWeight(result, settings);
      const pieces = [...c.pieces];
      if (/^Infinite (?:creature tokens|creature ETB|creature enters-the-battlefield triggers)$/i.test(result)) {
        if (pieces.length < 3)
          for (const payoff of payoffs)
            if (!pieces.includes(payoff))
              routes.push({ kind: 'combo', pieces: [...pieces, payoff], weight, reason: result + ' with damage from ' + name(payoff) });
        continue;
      }
      if (/^Infinite (?:\w+ )?mana$/i.test(result)) {
        const setup = has('Hullbreaker Horror')
          ? ' alternating a free rock and a mana-positive rock'
          : has('Tidespout Tyrant')
            ? ' alternating Sol Ring with a free permanent'
            : has("Jeska's Will")
              ? ' against a hand of at least seven cards with buyback'
              : has('Rings of Brighthearth')
                ? ' with two extra mana to copy the untap'
                : has("Lion's Eye Diamond")
                  ? ' with the outlet already on the battlefield'
                  : '';
        if (pieces.length < 3)
          for (const outlet of outlets)
            if (!pieces.includes(outlet) && (!has("Lion's Eye Diamond") || held(outlet)))
              routes.push({
                kind: 'combo',
                pieces: [...pieces, outlet],
                weight,
                reason: result + setup + ' to pay for repeated damage with ' + name(outlet),
              });
        continue;
      }
      const combat = /^Infinite (?:turns|combat phases)/i.test(result);
      if (combat && !creatures.length) continue;
      if (pieces.some((id) => name(id) === 'Dualcaster Mage') && !creatures.some((id) => !pieces.includes(id))) continue;
      if (
        !combat &&
        !/^(Win the game|Each opponent loses the game|Infinite (?:combat )?damage|Infinite (?:opponent )?life loss|Infinite mill|Infinite hasty creature tokens)$/i.test(
          result,
        )
      )
        continue;
      let reason = result;
      if (has('Aetherflux Reservoir')) reason += ' starting above 50 life';
      if (has('Approach of the Second Sun')) reason += ' by finding Approach again and casting it from hand';
      if (has('Mindcrank')) reason += ' after three quest counters and a life loss or mill trigger';
      if (has("Sevinne's Reclamation") && has('Dualcaster Mage'))
        reason += ' by sacrificing Dualcaster before each copied Reclamation resolves';
      if (combat) reason += ' with an attacker able to connect';
      if (pieces.some((id) => name(id) === 'Ancestral Statue') && pieces.some((id) => name(id) === 'Animar, Soul of Elements'))
        reason += ' once Animar has four counters and the Statue can bounce itself';
      if (pieces.some((id) => name(id) === "Thassa's Oracle")) reason += ' after emptying the library with the trigger on the stack';
      if (pieces.some((id) => name(id) === 'Bloodthirsty Conqueror' || name(id) === 'Exquisite Blood'))
        reason += ' after an initial life change';
      if (has('Dualcaster Mage') && !has("Sevinne's Reclamation")) reason += ' with a legal copy target before combat';
      routes.push({ kind: 'combo', pieces, weight, reason });
    }
  }
  // Exile decks convert repeated casts from outside the hand into damage.
  const exileEnablers = pool.filter(
    (id) =>
      held(id) &&
      /^(Reckless Impulse|Wrenn's Resolve|Jeska's Will|Light Up the Stage|Plargg and Nassari|Etali, Primal Storm|Outpost Siege|Laelia, the Blade Reforged|Professional Face-Breaker|Bonehoard Dracosaur|Wild Wasteland)$/.test(
        name(id),
      ),
  );
  if (exileEnablers.length >= 3)
    for (const id of pool)
      if (/^(Keeper of Secrets|Flaming Tyrannosaurus|Passionate Archaeologist)$/.test(name(id)))
        routes.push({
          kind: 'drain',
          pieces: [id],
          weight: 1,
          reason: 'Chain exile casts for damage using ' + exileEnablers.map(name).join(', '),
        });
  // Death triggers require a separate sacrifice engine and renewable fodder.
  // A wide board needs several attackers even after removal. The count
  // includes commanders and creatures already picked for other roles.
  const wideBoard = 6;
  const sharedTypeMinimum = 5;
  if (creatures.length >= wideBoard) {
    const engines = pool.filter((id) =>
      /^(Krenko, Mob Boss|Krenko, Tin Street Kingpin|Scute Swarm|Avenger of Zendikar|Tendershoot Dryad|Hornet Queen|Tempt with Vengeance|Secure the Wastes|Siege-Gang Commander|Myrel, Shield of Argive|Adeline, Resplendent Cathar)$/.test(
        name(id),
      ),
    );
    for (const engine of engines)
      for (const payoff of payoffs)
        routes.push({
          kind: 'drain',
          pieces: [engine, payoff],
          weight: 1,
          reason: 'Create waves of tokens with ' + name(engine) + ' to damage each opponent on entry',
        });
    const sacrifice = pool.filter((id) =>
      /^(Viscera Seer|Ashnod's Altar|Phyrexian Altar|Goblin Bombardment|Carrion Feeder)$/.test(name(id)),
    );
    for (const id of pool) {
      if (
        /^(Craterhoof Behemoth|Overwhelming Stampede|Triumph of the Hordes|Akroma's Will|Moonshaker Cavalry|End-Raze Forerunners|Beastmaster Ascension|Shared Animosity|Coat of Arms|Mirror Entity|Jetmir, Nexus of Revels)$/.test(
          name(id),
        )
      ) {
        const tribal = ['Shared Animosity', 'Coat of Arms'].includes(name(id));
        if (
          tribal &&
          !creatures.some((a) =>
            type(a)
              .split(' — ')[1]
              ?.split(' ')
              .some((t) => creatures.filter((b) => type(b).split(' — ')[1]?.split(' ').includes(t)).length >= sharedTypeMinimum),
          )
        )
          continue;
        routes.push({
          kind: 'combat',
          pieces: [id],
          weight: 1,
          reason: 'Build a wide attacking board and amplify combat damage' + (tribal ? ' with a shared creature type' : ''),
        });
      }
      if (
        (engines.some(held) ||
          present(
            /^(Reassembling Skeleton|Bloodghast|Gravecrawler|Liesa, Forgotten Archangel|Ophiomancer|Bitterblossom|Muldrotha, the Gravetide|Chatterfang, Squirrel General)$/,
          )) &&
        /^(Zulaport Cutthroat|Blood Artist|Bastion of Remembrance|Cruel Celebrant|Elas il-Kor, Sadistic Pilgrim)$/.test(name(id))
      )
        for (const outlet of sacrifice)
          routes.push({
            kind: 'drain',
            pieces: [id, outlet],
            weight: 1,
            reason: 'Sacrifice expendable creatures repeatedly to drain opponents',
          });
    }
  }
  return routes;
}
