import type { StatTargets } from '../contract';
import { askedBandOf } from '../formats/commander/bracket';

/**
 * The targets a reader measures a deck against at this bracket (T143): the asked group's lines (`askedBandOf`: bracket
 * 5 with the Tournament switch reads the tournament group) over the overall ones, or the targets unchanged when that
 * group is absent (the switch off, or too few decks). Deck stats, Fix, Add's band check, the buying lines and Build read
 * through it; ranking never does.
 */
export function targetsAtBracket<T extends StatTargets | null>(targets: T, bracket: number, competitive: boolean | undefined): T {
  const group = targets?.groups?.[askedBandOf(bracket, competitive)];
  if (!targets || !group) return targets;
  return {
    ...targets,
    source: group.source,
    label: group.label,
    lands: group.lands,
    basicLands: group.basicLands,
    roles: group.roles,
    curve: group.curve,
    types: group.types,
  };
}
