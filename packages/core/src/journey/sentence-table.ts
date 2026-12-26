import type { TagRef } from '../contract/cards';
import type { Sweeper } from './sweepers';

/** What every rule behind the comparison sentences (`sentences.ts`) is made of: a card as read, and the two kinds of rule. */

export interface SentenceCard {
  name: string;
  typeLine: string;
  manaValue: number;
  keywords: readonly string[];
  power: string | null;
  toughness: string | null;
  /** The card's tags with their parents; null when not loaded. */
  tags: readonly TagRef[] | null;
  /** Every face's rules text joined by newlines, '' for a card with none; null when not loaded or missing (`sentenceText`). */
  text: string | null;
}

export interface Sentence {
  key: string;
  text: string;
  kind: 'gain' | 'lose' | 'fact';
  /** "verified": both cards are known. "attributed": only says what the named card has. */
  evidence: 'verified' | 'attributed';
  /** Worth a line only when there is room: it gives way to every other sentence, a loss included. */
  minor?: boolean;
}

/** About one line under the cards: past it, a long name on the card going in gives way to a pronoun. */
export const MAX_SENTENCE_CHARS = 70;
/** A name no longer than this is kept however long the sentence: a pronoun would save next to nothing. */
export const SHORT_NAME_CHARS = 15;

export type Presence = 'yes' | 'no' | 'unknown';
export type CardType = 'creature' | 'artifact' | 'enchantment' | 'planeswalker' | 'land';

/** A card ready for reading. */
export interface Reading {
  card: SentenceCard;
  /** How sentences name it: the front face's name up to the comma, unless both cards would be named alike. */
  label: string;
  /** Rules text without reminder text, the card's own name written as "~" where it speaks of itself. */
  text: string | null;
  lines: readonly string[];
  frontType: string;
  land: boolean;
  /** The front face stays on the battlefield once cast or played. */
  permanent: boolean;
  /** What its "destroy" and "exile" clauses can take off the battlefield. */
  removals: readonly Removal[];
  /** What kind of mass removal it is; null without the sweeper tag or its text. */
  sweeper: Sweeper | null;
}

export interface Removal {
  verb: 'destroy' | 'exile';
  types: readonly CardType[];
}

export const tagged = (card: Reading, id: string): boolean => card.card.tags?.some((tag) => tag.id === id) ?? false;
export const says = (card: Reading, pattern: RegExp): boolean => card.text !== null && pattern.test(card.text);
/** "no" when the loaded text has none of the wordings, "unknown" otherwise. Only for patterns that cover every one. */
export const absentUnless = (card: Reading, anyWording: RegExp): Presence =>
  card.text !== null && !anyWording.test(card.text) ? 'no' : 'unknown';

export const possessive = (card: Reading): string => (card.label.endsWith('s') ? `${card.label}'` : `${card.label}'s`);

/**
 * A sentence whose subject is the card going in: `rest` follows its name. A long name gives way to "It", or to "This one"
 * where the sentence also names the other card and "It" could be either.
 */
export function aboutIncoming(incoming: Reading, rest: string, other?: Reading): string {
  const named = `${incoming.label} ${rest}`;
  const fits = named.length <= MAX_SENTENCE_CHARS || incoming.label.length <= SHORT_NAME_CHARS;
  return fits ? named : `${other ? 'This one' : 'It'} ${rest}`;
}

export type Rule = (outgoing: Reading, incoming: Reading) => Sentence[];

export interface Property {
  key: string;
  detect: (card: Reading) => Presence;
  applies?: (outgoing: Reading, incoming: Reading) => boolean;
  /** Having it is the disadvantage. */
  drawback?: boolean;
  /** The incoming card has it, the outgoing one is verified without it. */
  arrives: (has: Reading, lacks: Reading) => string;
  /** The outgoing card has it, the incoming one is verified without it. */
  leaves: (has: Reading, lacks: Reading) => string;
  /** One has it and the other is uncertain: says only what the one has. */
  about: (has: Reading) => string;
}

export function property(p: Property): Rule {
  return (outgoing, incoming) => {
    if (p.applies && !p.applies(outgoing, incoming)) return [];
    const out = p.detect(outgoing);
    const into = p.detect(incoming);
    if ((out === 'yes') === (into === 'yes')) return [];
    const arriving = into === 'yes';
    const verified = (arriving ? out : into) === 'no';
    const has = arriving ? incoming : outgoing;
    const lacks = arriving ? outgoing : incoming;
    const text = !verified ? p.about(has) : arriving ? p.arrives(has, lacks) : p.leaves(has, lacks);
    const kind = arriving !== (p.drawback ?? false) ? 'gain' : 'lose';
    return [{ key: p.key, text, kind, evidence: verified ? 'verified' : 'attributed' }];
  };
}

/** Two opposite ways of doing one job, each proven from its own card's text. */
export function contrast(c: {
  key: string;
  better: (card: Reading) => boolean;
  worse: (card: Reading) => boolean;
  gain: (incoming: Reading, outgoing: Reading) => string;
  lose: (incoming: Reading, outgoing: Reading) => string;
}): Rule {
  return (outgoing, incoming) => {
    const gain = c.better(incoming) && !c.better(outgoing) && c.worse(outgoing) && !c.worse(incoming);
    const lose = c.better(outgoing) && !c.better(incoming) && c.worse(incoming) && !c.worse(outgoing);
    if (!gain && !lose) return [];
    const text = gain ? c.gain(incoming, outgoing) : c.lose(incoming, outgoing);
    return [{ key: c.key, text, kind: gain ? 'gain' : 'lose', evidence: 'verified' }];
  };
}
