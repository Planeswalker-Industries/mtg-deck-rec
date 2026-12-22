/**
 * What a targets label (`StatTargets.label`) says about its sample, read from the fixed forms `statTargetsFor` and its
 * bracket groups write (`scoring/stat-targets.ts`):
 *
 * - "Typical decks": nothing from this commander.
 * - "<decks>, filled out with other <name> decks and typical decks" (either part alone too): too few decks on their own.
 * - "<decks>": the commander's (or its group's) own.
 *
 * A change to those forms changes this too; `population.test.ts` builds the labels through `statTargetsFor`, so a
 * reworded one fails there.
 */
const TYPICAL_LABEL = 'Typical decks';
/** What starts the blended part of a label. */
const FILLED_OUT = ', filled out with ';

export interface Population {
  /** The label without what it was filled out with. */
  short: string;
  /** Said beside the short form; null when the sample is the named decks alone. */
  note: string | null;
}

export function describePopulation(label: string): Population {
  if (label === TYPICAL_LABEL) return { short: label, note: 'Not specific to your commander' };
  const at = label.indexOf(FILLED_OUT);
  return at < 0 ? { short: label, note: null } : { short: label.slice(0, at), note: 'Blended sample' };
}
