/**
 * The words players and sites title a deck's categories with, singular where the plural only adds an "s". A dropped line
 * made of nothing else is not worth naming; any other is, in case it was a card. Never used to decide that a line is a
 * heading: only the catalog does that (`settleHeadings`).
 */
const HEADING_WORDS: ReadonlySet<string> = new Set(
  [
    // Card types
    'artifact aura basic battle creature enchantment equipment instant land legend legendary nonbasic noncreature permanent',
    'planeswalker sorcery sorceries spell token vehicle',
    // Jobs
    'acceleration advantage anthem blink board boardwipe bounce buff burn cantrip card clone combat combo condition copy counter',
    'counterspell damage discard dork drain draw enabler engine evasion extra filtering finisher fixing flicker gain graveyard hate',
    'interaction life lifegain looting mana mass mill outlet payoff piece pillowfort protection pump ramp reanimation recursion',
    'removal rock sac sacrifice selection single spot stax sweeper synergy synergies target targeted theft trick turn tutor utility',
    'value wheel win wincon wipe wrath',
    // Filing
    'and extras kindred main misc miscellaneous mainboard other support theme tribal typal',
  ].flatMap((line) => line.split(' ')),
);

/** Whether a line is made only of ordinary category words: "Ramp", "Board Wipes", "Mana Rocks & Dorks (12)". */
export function isOrdinaryHeading(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return words.length > 0 && words.every((word) => HEADING_WORDS.has(word) || HEADING_WORDS.has(word.replace(/s$/, '')));
}
