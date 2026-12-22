/**
 * Why a card of a correction's pair is part of the problem the correction was opened for, in one sentence, from what the
 * client already has: the bracket's own reading of the card, a listed combo, the validator's issues, or the counts Deck
 * stats makes. A reason is given only where it is proven; otherwise nothing is said.
 */
import type { BracketLimits, BracketSignals, CardId, DeckIssue, DeckIssueCode } from '../contract';
import { bracketLimitUse, EXTRA_TURNS_LIMIT, GAME_CHANGERS_LIMIT, limitOver, MASS_LAND_DENIAL_LIMIT } from '../formats/commander/bracket';
import { curveBucket, isFrontLand } from '../scoring/curve';
import { BRACKET_LINE, CURVE_LINE, lineCounter, type DeckStatsReport, type TallyCard } from './deck-tally';
import { CURVE_TOP_MANA_VALUE } from './deck-stats';
import { comboOver, LEGAL_LINE } from './fix';

/** A card as a reason reads it: as the tally counts it, under the name the screen shows. */
export interface ReasonCard extends TallyCard {
  name: string;
}

export interface CorrectionReasonInput {
  /** The line the correction works on, as `FixMove.line` names it. */
  line: string;
  /** Deck stats for the deck as it stands. */
  report: DeckStatsReport;
  /** The card in the deck. */
  outgoing: ReasonCard;
  /** The suggested card. */
  incoming: ReasonCard;
  /** `StatTargets.bracketLimits`. */
  limits: BracketLimits;
  signals: Pick<BracketSignals, 'massLandDenialIds' | 'extraTurnIds'>;
  /** The validator's issues (`DeckAnalysis.issues`). */
  issues: readonly DeckIssue[];
  /** The deck's cards by name, for a combo's other pieces. */
  nameOf: (id: CardId) => string | undefined;
}

/** What a card that counts toward one of these limits is; another limit is named by its own label. */
const LIMIT_IS: Readonly<Record<string, string>> = {
  [GAME_CHANGERS_LIMIT]: 'a Game Changer',
  [MASS_LAND_DENIAL_LIMIT]: 'mass land denial',
  [EXTRA_TURNS_LIMIT]: 'an extra-turn card',
};
/** Combo pieces named before the rest are counted: two names fit a line or two on a phone. */
const MAX_PARTNERS_NAMED = 2;
/** The validator's issues that say why one card may not be in the deck, the plainest first. */
const CARD_ISSUES: readonly DeckIssueCode[] = [
  'NOT_LEGAL',
  'OUTSIDE_COLOR_IDENTITY',
  'SINGLETON_VIOLATION',
  'COMPANION_CONDITION',
  'INVALID_COMPANION',
];

/** The limits the deck breaks that the card counts toward, as the bracket code itself classifies it. */
function limitReason({ report, outgoing, limits, signals }: CorrectionReasonInput): string | null {
  const broken = new Set(report.bracket.limits.filter(limitOver).map((use) => use.key));
  const counted = bracketLimitUse(
    (id) => id === outgoing.id,
    {
      gameChangers: outgoing.gameChanger ? 1 : 0,
      massLandDenial: signals.massLandDenialIds.includes(outgoing.id) ? 1 : 0,
      extraTurns: signals.extraTurnIds.includes(outgoing.id) ? 1 : 0,
    },
    report.bracket.chosen,
    limits,
  ).filter((use) => use.count > 0 && broken.has(use.key));
  const is = counted.flatMap((use) => LIMIT_IS[use.key] ?? []);
  const toward = counted.filter((use) => !LIMIT_IS[use.key]).map((use) => use.label);
  const parts = [
    ...(is.length > 0 ? [`is ${is.join(' and ')}`] : []),
    ...(toward.length > 0 ? [`counts toward ${toward.join(' and ')}`] : []),
  ];
  return parts.length > 0 ? `${outgoing.name} ${parts.join(' and ')}.` : null;
}

/** "Y", "Y and Z", "Y, Z and 2 more cards". */
function nameList(names: readonly string[]): string {
  const shown = names.slice(0, MAX_PARTNERS_NAMED);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more ${more === 1 ? 'card' : 'cards'}`;
  return shown.join(' and ');
}

/** A complete listed combo the bracket doesn't allow, with the card in it. */
function comboReason({ report, outgoing, limits, nameOf }: CorrectionReasonInput): string | null {
  const combo = report.bracket.combos.find(
    (c) => c.alsoNeeded.length === 0 && c.pieceIds.includes(outgoing.id) && comboOver(c, report.bracket.chosen, limits),
  );
  const partners = combo?.pieceIds.filter((id) => id !== outgoing.id).flatMap((id) => nameOf(id) ?? []) ?? [];
  return partners.length > 0 ? `${outgoing.name} is part of a combo with ${nameList(partners)}.` : null;
}

function legalReason({ outgoing, issues }: CorrectionReasonInput): string | null {
  const own = issues.filter((issue) => issue.cardId === outgoing.id);
  const issue = CARD_ISSUES.map((code) => own.find((i) => i.code === code)).find((i) => i !== undefined);
  if (!issue) return null;
  switch (issue.code) {
    case 'NOT_LEGAL':
      return `${outgoing.name} isn't legal in Commander.`;
    case 'OUTSIDE_COLOR_IDENTITY':
      return `${outgoing.name} is outside your commander's colors.`;
    case 'SINGLETON_VIOLATION':
      return issue.limit === undefined
        ? issue.message
        : `Your deck has more than ${issue.limit} ${issue.limit === 1 ? 'copy' : 'copies'} of ${outgoing.name}.`;
    default:
      return issue.message;
  }
}

/** What the card's mana value step holds against the average, when that is why the card goes out or comes in. */
function curveReason({ report, outgoing, incoming }: CorrectionReasonInput): string | null {
  if (report.curve.ok) return null;
  const step = (card: ReasonCard, off: (held: number, average: number) => boolean): string | null => {
    if (isFrontLand(card.typeLine)) return null;
    const bar = report.curve.bars[Number(curveBucket(card.manaValue))];
    if (!bar) return null;
    const average = Math.round(bar.target);
    if (!off(bar.value, average)) return null;
    const at = bar.manaValue === CURVE_TOP_MANA_VALUE ? `${CURVE_TOP_MANA_VALUE} or more` : String(bar.manaValue);
    const cards = bar.value === 1 ? 'card' : 'cards';
    return `${card.name} has mana value ${card.manaValue}: your deck has ${bar.value} ${cards} at ${at}, the average is ${average}.`;
  };
  return step(outgoing, (held, average) => held > average) ?? step(incoming, (held, average) => held < average);
}

/** A line over its range blames the card going out; a line under it names what the card coming in adds. */
function statReason({ line, report, outgoing, incoming }: CorrectionReasonInput): string | null {
  const stat = report.stats.find((s) => s.key === line);
  if (!stat || stat.ok) return null;
  const counts = lineCounter(report.mana);
  // A colour's sources are a minimum, so never above.
  if (stat.group !== 'colours' && stat.value > stat.target) {
    // "Lands" and the card types are plurals; the roles are not.
    const above = stat.group === 'roles' ? 'is above its' : 'are above their';
    return counts(outgoing, stat) ? `${outgoing.name} counts toward ${stat.label}, which ${above} range.` : null;
  }
  return counts(incoming, stat) ? `${incoming.name} counts toward ${stat.label}.` : null;
}

/** The sentence under the problem's name; null where nothing is proven, or only the power reading is over. */
export function correctionReason(input: CorrectionReasonInput): string | null {
  switch (input.line) {
    case BRACKET_LINE:
      return limitReason(input) ?? comboReason(input);
    case LEGAL_LINE:
      return legalReason(input);
    case CURVE_LINE:
      return curveReason(input);
    default:
      return statReason(input);
  }
}
