import type { Bracket, StatTargets } from '../contract';
import { BRACKET_BANDS, bracketLimitsOf, type BracketCards, type BracketRules } from '../formats/commander/bracket';
import { CURVE_TOP_MANA_VALUE } from '../journey/deck-stats';
import { commanderShare } from './corpus';
import type { RoleTarget } from './cut';
import { blendProfile, groupCorpus, groupDecksLabel, groupShare } from './groups';
import { STAT_CARD_TYPES, type Profile } from './curve';
import { roleTargetsFor, type RankCorpus } from './rank';

export interface StatTargetsInput {
  /**
   * The commander's corpus; null when the corpus has nothing for them. The share reads its effective deck count (own
   * plus borrowed partner decks at their weight); the label names its own decks and says when partners' were borrowed.
   */
  corpus: (RankCorpus & { ownDeckCount: number; borrowedDeckCount: number }) | null;
  genericRoles: readonly RoleTarget[];
  /** `typical_deck_profile()`'s curve. */
  typicalCurve: Profile;
  /** `typical_deck_profile()`'s types (T071); empty until a full pass has written type profiles, which leaves types out. */
  typicalTypes: Profile;
  /**
   * The commander's nonland cards per type over the corpus's source decks at their weights; empty when unknown. A
   * group's own types come with the corpus (`GroupProfile.typeProfile`).
   */
  commanderTypes: Profile;
  /** `app_config.scoring.build`'s typical land counts and colour source caps by colour count. */
  build: { landCounts: readonly number[]; basicLandCounts: readonly number[]; colourSourceCaps: readonly (number | null)[] };
  colourCount: number;
  bracketRules: BracketRules;
  /** The Game Changers' categories and their names (`bracket_cards()`), for the limits the client checks. */
  bracketCards: Pick<BracketCards, 'gameChangerCategories' | 'categoryNames'>;
  /** The commanders as the label names them: "Liesa", "Tymna & Thrasios". */
  commanderLabel: string;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function at(values: readonly number[], index: number, name: string): number {
  const value = values[index];
  if (value === undefined) throw new Error(`${name} has no value for ${index} colours.`);
  return value;
}

type StatCorpus = NonNullable<StatTargetsInput['corpus']>;
/** The lines a group lays over the overall targets. */
type TargetLines = Pick<StatTargets, 'lands' | 'basicLands' | 'roles' | 'curve' | 'types'>;

/** The lines for one corpus: its averages blended toward typical decks by the commander's share (`share`). */
function linesFor(input: StatTargetsInput, corpus: StatCorpus | null, commanderTypes: Profile, share: number): TargetLines {
  const blend = (own: number | null | undefined, typical: number) =>
    own === null || own === undefined || share === 0 ? round1(typical) : round1(share * own + (1 - share) * typical);
  const ownCurve = corpus && Object.keys(corpus.curveProfile).length > 0 ? corpus.curveProfile : null;
  const ownTypes = corpus && Object.keys(commanderTypes).length > 0 ? commanderTypes : null;
  const hasTypes = Object.keys(input.typicalTypes).length > 0;
  return {
    lands: blend(corpus?.landCount, at(input.build.landCounts, input.colourCount, 'landCounts')),
    basicLands: blend(corpus?.basicLandCount, at(input.build.basicLandCounts, input.colourCount, 'basicLandCounts')),
    roles: (corpus ? roleTargetsFor(input.genericRoles, corpus) : [...input.genericRoles]).map((t) => ({
      roleId: t.roleId,
      label: t.label,
      target: t.target,
    })),
    curve: Array.from({ length: CURVE_TOP_MANA_VALUE + 1 }, (_, bar) =>
      blend(ownCurve ? (ownCurve[String(bar)] ?? 0) : null, input.typicalCurve[String(bar)] ?? 0),
    ),
    types: hasTypes
      ? STAT_CARD_TYPES.map((t) => ({
          cardType: t.key,
          label: t.label,
          target: blend(ownTypes ? (ownTypes[t.key] ?? 0) : null, input.typicalTypes[t.key] ?? 0),
        }))
      : [],
  };
}

/**
 * Each bracket group's targets (T143), when the corpus carries groups: the group corpus (`groupCorpus`) and the group's
 * card types blended toward the commander's by the group's share, then toward typical decks as the overall targets.
 * Groups too small to move the targets are left out, so a reader falls back to the overall ones.
 */
function groupTargets(input: StatTargetsInput, corpus: StatCorpus, share: number, source: StatTargets['source']): StatTargets['groups'] {
  const groups: NonNullable<StatTargets['groups']> = {};
  for (const band of BRACKET_BANDS) {
    const group = corpus.groups?.[band];
    const own = groupShare(group, corpus.settings);
    if (!group || own === 0) continue;
    const types = blendProfile(group.typeProfile, input.commanderTypes, own);
    const fills = [own < 1 ? `other ${input.commanderLabel} decks` : null, share < 1 ? 'typical decks' : null].filter((f) => f !== null);
    const borrowed = group.effectiveDeckCount > group.deckCount ? ' with partner decks' : '';
    const named = `${groupDecksLabel(input.commanderLabel, band, group.deckCount)}${borrowed}`;
    groups[band] = {
      source,
      label: fills.length > 0 ? `${named}, filled out with ${fills.join(' and ')}` : named,
      ...linesFor(input, groupCorpus(corpus, band), types, share),
    };
  }
  return groups;
}

/**
 * Deck stats' targets: the commander's averages blended toward typical decks by the commander's share (T045). With
 * bracket groups in the corpus (T143), `groups` holds each group's.
 */
export function statTargetsFor(input: StatTargetsInput): StatTargets {
  const { corpus } = input;
  const share = corpus ? commanderShare(corpus.effectiveDeckCount, corpus.settings) : 0;
  const source = share >= 1 ? 'commander' : share > 0 ? 'blended' : 'typical';
  const borrowed = corpus !== null && corpus.borrowedDeckCount > 0 ? ' with partner decks' : '';
  const named = `${input.commanderLabel} decks (${corpus?.ownDeckCount ?? 0})${borrowed}`;
  const label = source === 'commander' ? named : source === 'blended' ? `${named}, filled out with typical decks` : 'Typical decks';
  return {
    source,
    label,
    ...linesFor(input, corpus, input.commanderTypes, share),
    colourSourceCap: input.build.colourSourceCaps[input.colourCount] ?? null,
    bracketLimits: bracketLimitsOf(input.bracketRules, input.bracketCards),
    ...(corpus?.groups && share > 0 ? { groups: groupTargets(input, corpus, share, source) } : {}),
  };
}
