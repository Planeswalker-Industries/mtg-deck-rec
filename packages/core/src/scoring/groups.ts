import { BRACKET_BANDS, bandOf, CEDH_BRACKET, type BracketBand } from '../formats/commander/bracket';
import { commanderShare, type CorpusSource } from './corpus';
import type { Profile } from './curve';
import type { GroupProfile, RankCorpus } from './rank';

/** The lowest bracket: where a group's bracket range starts counting. */
const LOWEST_BRACKET = 1;

/** A group's share of its own targets: how far its decks move the commander's overall profile toward the group's (T143). */
export const groupShare = (group: GroupProfile | undefined, settings: RankCorpus['settings']): number =>
  group ? commanderShare(group.effectiveDeckCount, settings) : 0;

/**
 * A profile blended toward `overall` by `share`, entry by entry. An entry missing on one side is 0 there (the decks ran
 * none). An empty group profile is unknown and reads `overall`; an empty overall one reads the group's.
 */
export function blendProfile(group: Profile, overall: Profile, share: number): Profile {
  const groupKeys = Object.keys(group);
  if (share === 0 || groupKeys.length === 0) return overall;
  const overallKeys = Object.keys(overall);
  if (overallKeys.length === 0) return group;
  const keys = new Set([...overallKeys, ...groupKeys]);
  return Object.fromEntries([...keys].map((k) => [k, share * (group[k] ?? 0) + (1 - share) * (overall[k] ?? 0)]));
}

const blendCount = (group: number | null, overall: number | null | undefined, share: number): number | null | undefined =>
  group === null || share === 0 ? overall : overall === null || overall === undefined ? group : share * group + (1 - share) * overall;

/**
 * The corpus a group's targets read (T143): role and curve profiles and land counts blended from the overall ones toward
 * the group's by the group's share (`commanderShare` of its effective decks). The effective deck count stays the
 * overall one, so targets still move toward typical decks by the commander's share; everything else is unchanged. A
 * group with no decks returns `corpus` itself.
 */
export function groupCorpus<C extends RankCorpus>(corpus: C, band: BracketBand): C {
  const group = corpus.groups?.[band];
  const share = groupShare(group, corpus.settings);
  if (!group || share === 0) return corpus;
  return {
    ...corpus,
    roleProfile: blendProfile(group.roleProfile, corpus.roleProfile, share),
    curveProfile: blendProfile(group.curveProfile, corpus.curveProfile, share),
    landCount: blendCount(group.landCount, corpus.landCount, share),
    basicLandCount: blendCount(group.basicLandCount, corpus.basicLandCount, share),
  };
}

/** The brackets a counted band holds, lowest first. */
const bracketsOf = (band: BracketBand): number[] =>
  Array.from({ length: CEDH_BRACKET - LOWEST_BRACKET + 1 }, (_, i) => LOWEST_BRACKET + i).filter((b) => bandOf(b) === band);

/** A group's decks as a label names them: "Atraxa decks at brackets 4–5 (812)", "Atraxa tournament decks (40)". */
export function groupDecksLabel(commanderLabel: string, band: BracketBand, deckCount: number): string {
  if (band === 'cedh') return `${commanderLabel} tournament decks (${deckCount})`;
  const brackets = bracketsOf(band);
  const first = brackets[0];
  const last = brackets[brackets.length - 1];
  const range = first === last ? `bracket ${first}` : `brackets ${first}–${last}`;
  return `${commanderLabel} decks at ${range} (${deckCount})`;
}

/** One commander key's decks in one bracket group (`commander_band_stats`), parsed. */
export interface KeyGroupStats {
  band: BracketBand;
  deckCount: number;
  roleProfile: Profile;
  curveProfile: Profile;
  typeProfile: Profile;
  landCount: number | null;
  basicLandCount: number | null;
}

/**
 * Each bracket group's profile over a corpus's source keys (T143), weighted as the overall profile is: each key's
 * group averages by its group decks at the key's weight, so borrowed partner decks count at `partnerPoolWeight`. The
 * label's deck count is the own key's. A group no source has decks in is absent.
 */
export function sourcesGroups(
  sources: readonly CorpusSource[],
  groupsOf: (keyId: number) => readonly KeyGroupStats[],
): Partial<Record<BracketBand, GroupProfile>> {
  const groups: Partial<Record<BracketBand, GroupProfile>> = {};
  for (const band of BRACKET_BANDS) {
    let decks = 0;
    let effective = 0;
    const profiles = {
      roleProfile: {} as Record<string, number>,
      curveProfile: {} as Record<string, number>,
      typeProfile: {} as Record<string, number>,
    };
    const counts = { landCount: { total: 0, decks: 0 }, basicLandCount: { total: 0, decks: 0 } };
    for (const source of sources) {
      const row = groupsOf(source.id).find((g) => g.band === band);
      if (!row || row.deckCount <= 0) continue;
      const weighted = row.deckCount * source.weight;
      if (!source.borrowed) decks += row.deckCount;
      effective += weighted;
      for (const key of ['roleProfile', 'curveProfile', 'typeProfile'] as const) {
        for (const [entry, average] of Object.entries(row[key])) profiles[key][entry] = (profiles[key][entry] ?? 0) + average * weighted;
      }
      for (const key of ['landCount', 'basicLandCount'] as const) {
        const value = row[key];
        if (value === null) continue;
        counts[key].total += value * weighted;
        counts[key].decks += weighted;
      }
    }
    if (effective <= 0) continue;
    const average = (totals: Record<string, number>) => Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, v / effective]));
    const count = ({ total, decks: d }: { total: number; decks: number }) => (d > 0 ? total / d : null);
    groups[band] = {
      deckCount: decks,
      effectiveDeckCount: effective,
      roleProfile: average(profiles.roleProfile),
      curveProfile: average(profiles.curveProfile),
      typeProfile: average(profiles.typeProfile),
      landCount: count(counts.landCount),
      basicLandCount: count(counts.basicLandCount),
    };
  }
  return groups;
}
