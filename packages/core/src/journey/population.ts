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
  /**
   * The label around its deck count, "Liesa decks" (60) "", with the whole sample said out in full; null for a label that
   * counts no decks ("Typical decks").
   */
  counted: { before: string; decks: string; after: string; full: string } | null;
}

/** "Liesa decks (60)" and whatever follows the count. */
const COUNTED_LABEL = /^(.*?) \((\d+)\)(.*)$/;

function countedIn(label: string, short: string): Population['counted'] {
  const [, before, decks, after] = COUNTED_LABEL.exec(short) ?? [];
  if (before === undefined || decks === undefined || after === undefined) return null;
  return { before, decks, after, full: `${decks} ${before}${after}${label.slice(short.length)}` };
}

export function describePopulation(label: string): Population {
  if (label === TYPICAL_LABEL) return { short: label, note: 'Not specific to your commander', counted: null };
  const at = label.indexOf(FILLED_OUT);
  const short = at < 0 ? label : label.slice(0, at);
  return { short, note: at < 0 ? null : 'Blended sample', counted: countedIn(label, short) };
}
