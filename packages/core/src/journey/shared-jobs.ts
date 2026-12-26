/**
 * The jobs a suggestion shares with the card it would replace, in plain words for "What changes": without the
 * one the heading above the cards already names, and without Tagger's own terms.
 */
import type { TagMatch } from '../contract';
import { COVERAGE, SWEEPER_TAG_ID, WIPE_KINDS } from './coverage';

/** Scryfall Tagger's `sweeper-one-sided` tag: mass removal too, under a heading that says so. */
const ONE_SIDED_SWEEPER_TAG_ID = '33b97ce5-f156-4332-9ecc-1e0256702f26';
/** The tags that say a card is mass removal. */
export const SWEEPER_TAG_IDS: readonly string[] = [SWEEPER_TAG_ID, ONE_SIDED_SWEEPER_TAG_ID];

/** The commonest job tags among played cards, by label with spaces; any other tag is said by that label. */
const PLAIN_WORDS: Readonly<Record<string, string>> = {
  draw: 'draws cards',
  'pure draw': 'draws cards',
  'card advantage': 'gets you more cards',
  'repeatable card advantage': 'keeps getting you cards',
  'repeatable draw': 'draws cards again and again',
  'repeatable pure draw': 'draws cards again and again',
  'draw engine': 'keeps drawing cards',
  'burst draw': 'draws a lot at once',
  impulse: 'looks at the top cards',
  'impulsive draw': 'lends you cards from the top',
  loot: 'draws, then discards',
  ramp: 'gets you more mana',
  'mana producer': 'makes mana',
  'mana rock': 'is an artifact that makes mana',
  'mana dork': 'is a creature that makes mana',
  'land ramp': 'puts extra lands into play',
  ritual: 'gives a burst of mana',
  'cost reducer': 'makes spells cost less',
  removal: 'removes threats',
  'spot removal': 'removes one thing at a time',
  sweeper: 'removes many at once',
  'sweeper one sided': "hits only your opponents' side",
  'removal creature': 'removes creatures',
  'removal artifact': 'removes artifacts',
  'removal enchantment': 'removes enchantments',
  'removal planeswalker': 'removes planeswalkers',
  'removal land': 'removes lands',
  'removal nonland': 'removes anything but lands',
  'removal permanent': 'removes any permanent',
  'removal destroy': 'destroys things',
  'removal exile': 'exiles things',
  'removal bounce': 'sends things back to hand',
  'removal burn': 'removes things with damage',
  'removal sacrifice': 'makes players sacrifice',
  'repeatable removal': 'removes things again and again',
  burn: 'deals damage',
  counterspell: 'counters spells',
  protection: 'protects your cards',
  'protects creature': 'protects creatures',
  'protects all': 'protects your whole team',
  recursion: 'gets cards back',
  'recursion creature': 'gets creatures back',
  reanimate: 'brings cards back into play',
  tutor: 'searches your library',
  'tutor land': 'finds lands',
  lifegain: 'gains you life',
  'repeatable lifegain': 'keeps gaining you life',
  evasion: 'gets past blockers',
  'gives evasion': 'helps creatures get past blockers',
  'repeatable token generator': 'keeps making tokens',
  'repeatable creature tokens': 'keeps making creature tokens',
  'sacrifice outlet': 'lets you sacrifice your own cards',
  'gives pp counters': 'hands out +1/+1 counters',
};

/** The tags a heading already says: its coverage's, or its role's own. */
function namedBy(heading: string | null, roles: readonly { key: string; label: string }[]): ReadonlySet<string> {
  const coverage = WIPE_KINDS.some((kind) => kind.label === heading)
    ? COVERAGE.find((kind) => kind.tagId === SWEEPER_TAG_ID)
    : COVERAGE.find((kind) => kind.label === heading);
  if (!coverage) return new Set(roles.filter((role) => role.label === heading).map((role) => role.key));
  return new Set<string>(coverage.tagId === SWEEPER_TAG_ID ? [coverage.tagId, ONE_SIDED_SWEEPER_TAG_ID] : [coverage.tagId]);
}

/**
 * `matched` is the suggestion's tag matches, `heading` the job named over the two cards (null while there is none) and
 * `roles` the role lines a heading can come from. Each job is said once.
 */
export function sharedJobWords(
  matched: readonly Pick<TagMatch, 'candidateTag' | 'via' | 'distance'>[],
  heading: string | null,
  roles: readonly { key: string; label: string }[],
): string[] {
  const said = namedBy(heading, roles);
  const words = matched.flatMap(({ candidateTag, via, distance }) => {
    // A looser match is named by what the two cards have in common, not by the candidate's narrower tag.
    const tag = distance === 0 || !via ? candidateTag : via;
    if (said.has(tag.id)) return [];
    const label = tag.label.replaceAll('-', ' ').toLowerCase();
    return [PLAIN_WORDS[label] ?? label];
  });
  return [...new Set(words)];
}
