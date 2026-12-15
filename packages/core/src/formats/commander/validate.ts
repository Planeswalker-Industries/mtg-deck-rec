import type { Bracket, CardId, DeckIssue, DeckSection } from '../../contract';
import { gameChangerLimit, type BracketRules } from './bracket';
import { fitsIdentity } from './color-identity';
import { companionBreaks, companionRule, isCompanionCard, type CompanionCardFacts } from './companion';

/** The card facts Commander rules need; mirrors columns on public.cards. */
export interface CommanderCardFacts {
  id: CardId;
  name: string;
  colorIdentityMask: number;
  legalCommander: 'legal' | 'not_legal' | 'banned' | 'restricted';
  canBeCommander: boolean;
  partnerKind: string | null;
  partnerQualifier: string | null;
  /** null = one copy; 0 = any number; otherwise the printed limit (e.g. 7 for Seven Dwarves). */
  copyLimit: number | null;
  gameChanger: boolean;
}

export interface CommanderDeckEntry {
  card: CommanderCardFacts;
  quantity: number;
  section: DeckSection;
}

export const COMMANDER_DECK_SIZE = 100;

const frontName = (name: string) => name.split(' // ')[0] ?? name;

/** The facts the partner rules read. */
export type PartnerFacts = Pick<CommanderCardFacts, 'name' | 'partnerKind' | 'partnerQualifier'>;

/** Whether two commanders may share the command zone. */
export function isValidPartnerPair(a: PartnerFacts, b: PartnerFacts): boolean {
  const kinds = new Set([a.partnerKind, b.partnerKind]);
  if (a.partnerKind === 'partner' && b.partnerKind === 'partner') return true;
  if (a.partnerKind === 'partner_with' && b.partnerKind === 'partner_with') {
    return a.partnerQualifier === frontName(b.name) && b.partnerQualifier === frontName(a.name);
  }
  if (a.partnerKind === 'partner_qualified' && b.partnerKind === 'partner_qualified') {
    return a.partnerQualifier !== null && a.partnerQualifier === b.partnerQualifier;
  }
  if (a.partnerKind === 'friends_forever' && b.partnerKind === 'friends_forever') return true;
  if (kinds.has('choose_background') && kinds.has('background')) return true;
  if (kinds.has('doctor') && kinds.has('doctors_companion')) return true;
  return false;
}

/**
 * Issues that leave a deck without a commander to play (none, one that can't lead, a pair that can't share the zone):
 * the deck tool asks the player to pick one from the deck before any recommendation (T138).
 */
const COMMANDER_PICK_CODES: ReadonlySet<DeckIssue['code']> = new Set(['MISSING_COMMANDER', 'INVALID_COMMANDER', 'INVALID_PARTNER_PAIR']);

/** Whether the deck's commanders must be picked again before recommendations can run. */
export function needsCommanderPick(issues: readonly Pick<DeckIssue, 'code'>[]): boolean {
  return issues.some((issue) => COMMANDER_PICK_CODES.has(issue.code));
}

/** Union of the commanders' color identities. */
export function deckIdentityMask(commanders: readonly CommanderCardFacts[]): number {
  return commanders.reduce((mask, c) => mask | c.colorIdentityMask, 0);
}

/**
 * Checks a Commander deck. Issues are informational for pasted decks: recommendations still run,
 * and the UI shows what would make the deck legal.
 *
 * A `companion` entry sits outside the 100: it is checked for legality and colour identity like any card, and against
 * its own condition when `companionFacts` holds the facts for it, the commanders and the 99.
 */
export function validateCommanderDeck(
  commanders: readonly CommanderCardFacts[],
  entries: readonly CommanderDeckEntry[],
  bracket: Bracket,
  rules: Pick<BracketRules, 'gameChangerLimits'>,
  companionFacts?: ReadonlyMap<CardId, CompanionCardFacts>,
): DeckIssue[] {
  const issues: DeckIssue[] = [];
  const issue = (code: DeckIssue['code'], message: string, cardId?: CardId) =>
    issues.push(cardId === undefined ? { code, message } : { code, message, cardId });

  if (commanders.length === 0) issue('MISSING_COMMANDER', 'Pick a commander.');
  if (commanders.length > 2) issue('INVALID_COMMANDER', 'A deck can have at most two commanders.');
  for (const c of commanders) {
    if (!c.canBeCommander) issue('INVALID_COMMANDER', `${c.name} can't be your commander.`, c.id);
  }
  const [first, second] = commanders;
  // A Background leads only beside a Choose a Background commander; two Backgrounds are the pair issue below.
  if (first && commanders.length === 1 && first.canBeCommander && first.partnerKind === 'background') {
    issue('INVALID_COMMANDER', `${first.name} is a Background: add a commander with Choose a Background.`, first.id);
  }
  if (first && second && commanders.length === 2 && !isValidPartnerPair(first, second)) {
    issue('INVALID_PARTNER_PAIR', `${first.name} and ${second.name} can't be commanders together.`);
  }

  const identity = deckIdentityMask(commanders);
  // A deck from the saved-deck editor also lists each commander as a 'commander' entry: count it once.
  const commanderIds = new Set(commanders.map((c) => c.id));
  const deckCards = entries.filter((e) => e.section === 'main' || (e.section === 'commander' && !commanderIds.has(e.card.id)));
  const copies = new Map<CardId, { card: CommanderCardFacts; quantity: number }>();

  for (const { card, quantity } of [...commanders.map((card) => ({ card, quantity: 1 })), ...deckCards]) {
    const seen = copies.get(card.id);
    copies.set(card.id, { card, quantity: (seen?.quantity ?? 0) + quantity });
  }

  let gameChangers = 0;
  for (const { card, quantity } of copies.values()) {
    if (card.legalCommander !== 'legal') issue('NOT_LEGAL', `${card.name} isn't legal in Commander.`, card.id);
    if (commanders.length > 0 && !fitsIdentity(card.colorIdentityMask, identity)) {
      issue('OUTSIDE_COLOR_IDENTITY', `${card.name} is outside your commander's colors.`, card.id);
    }
    const limit = card.copyLimit === 0 ? Number.POSITIVE_INFINITY : (card.copyLimit ?? 1);
    if (quantity > limit) {
      issues.push({
        code: 'SINGLETON_VIOLATION',
        message: `${card.name}: ${quantity} copies, but the limit is ${limit}.`,
        cardId: card.id,
        limit,
      });
    }
    if (card.gameChanger) gameChangers++;
  }

  issues.push(...companionIssues(commanders, entries, copies, companionFacts));

  const size = [...copies.values()].reduce((n, c) => n + c.quantity, 0);
  if (size !== COMMANDER_DECK_SIZE) {
    issue('WRONG_DECK_SIZE', `Deck has ${size} cards; Commander decks have ${COMMANDER_DECK_SIZE}.`);
  }
  if (gameChangers > gameChangerLimit(bracket, rules)) {
    issue('OVER_BRACKET_GC_LIMIT', `${gameChangers} Game Changers is over the limit for bracket ${bracket}.`);
  }
  return issues;
}

/** The companion's issues: what it is, its legality and colours, then its condition over the commanders and the 99. */
function companionIssues(
  commanders: readonly CommanderCardFacts[],
  entries: readonly CommanderDeckEntry[],
  copies: ReadonlyMap<CardId, { card: CommanderCardFacts; quantity: number }>,
  facts: ReadonlyMap<CardId, CompanionCardFacts> | undefined,
): DeckIssue[] {
  const companions = entries.filter((e) => e.section === 'companion');
  const [entry] = companions;
  if (!entry) return [];
  const issues: DeckIssue[] = [];
  const issue = (code: DeckIssue['code'], message: string, cardId?: CardId) =>
    issues.push(cardId === undefined ? { code, message } : { code, message, cardId });

  if (companions.reduce((n, e) => n + e.quantity, 0) > 1) issue('INVALID_COMPANION', 'A deck can have only one companion.');
  const identity = deckIdentityMask(commanders);
  for (const { card } of new Map(companions.map((e) => [e.card.id, e])).values()) {
    if (card.legalCommander !== 'legal') issue('NOT_LEGAL', `${card.name} isn't legal in Commander.`, card.id);
    if (commanders.length > 0 && !fitsIdentity(card.colorIdentityMask, identity)) {
      issue('OUTSIDE_COLOR_IDENTITY', `${card.name} is outside your commander's colors.`, card.id);
    }
  }
  if (companions.length > 1) return issues;

  const companion = entry.card;
  const companionFacts = facts?.get(companion.id);
  if (companionFacts && !isCompanionCard(companionFacts.keywords)) {
    issue('INVALID_COMPANION', `${companion.name} isn't a companion.`, companion.id);
    return issues;
  }
  const rule = companionRule(companion.name);
  if (!rule) return issues;
  if (!rule.qualifies) {
    issue('INVALID_COMPANION', `${rule.short} can't be a companion in Commander: ${rule.condition}.`, companion.id);
    return issues;
  }
  if (!facts || commanders.length === 0) return issues;

  const commanderIds = new Set(commanders.map((c) => c.id));
  const factsOf = (id: CardId) => {
    const found = facts.get(id);
    return found ? [found] : [];
  };
  const breaking = new Set(
    companionBreaks(rule, {
      commanders: commanders.flatMap((c) => factsOf(c.id)),
      cards: [...copies.values()].filter(({ card }) => !commanderIds.has(card.id)).flatMap(({ card }) => factsOf(card.id)),
    }),
  );
  for (const c of commanders) {
    if (breaking.has(c.id)) issue('INVALID_COMPANION', `${c.name} breaks ${rule.short}'s condition: ${rule.condition}.`, c.id);
  }
  for (const { card } of copies.values()) {
    if (!commanderIds.has(card.id) && breaking.has(card.id)) {
      issue('COMPANION_CONDITION', `${card.name} breaks ${rule.short}'s condition: ${rule.condition}.`, card.id);
    }
  }
  return issues;
}
