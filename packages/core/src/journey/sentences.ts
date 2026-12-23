import type { CardRules, TagRef } from '../contract/cards';
import { isFrontLand } from '../scoring/add';
import { SPOT_REMOVAL_TAG_ID, SWEEPER_TAG_ID } from './coverage';
import { article, withoutReminders } from './rules-text';
import { classifySweeper, opposedModes, sweeperAmount, type Sweeper, type SweeperRestriction } from './sweepers';

/**
 * A few true sentences about what changes when one card replaces another, for Swap and the correction pairs. A fixed
 * table of properties, each read from Tagger tags (by UUID), keywords or the rules text: no model, no card list.
 *
 * Every property is read as one of three states. "yes": the card has it. "no": verified without it, which takes loaded
 * rules text and either a text pattern that covers every way the property is printed or printed proof of the opposite.
 * "unknown": anything else. A missing tag is never "no". "You lose …" and "unlike …" sentences need "yes" on one card
 * and "no" on the other; with "unknown" on the other side the sentence only names the card that has the property.
 *
 * They are worded as one player would tell another, the card going in as the subject.
 */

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
}

/** Three sentences fit under the two cards on a phone; the rest open from the heading of "What changes". */
export const MAX_SENTENCES_SHOWN = 3;

/** A longer "for each …" clause is left out of a cost reduction sentence, which should stay near 70 characters. */
const MAX_CONDITION_CHARS = 40;

/** About one line under the cards: past it, a long name on the card going in gives way to a pronoun. */
const MAX_SENTENCE_CHARS = 70;
/** A name no longer than this is kept however long the sentence: a pronoun would save next to nothing. */
const SHORT_NAME_CHARS = 15;

/** Longer lists of card types don't fit a line; three still do. */
const MAX_TYPES_LISTED = 3;

/** Tagger tags, by UUID; the two coverage counts share `coverage.ts`'s. */
const REPEATABLE_REMOVAL_TAG = 'cd7d50fb-4058-4892-9d2b-b395357fd5c2';
const REPEATABLE_DRAW_TAG = '544b4fd6-abf7-4ae3-846f-d8d1e134054c';

type Presence = 'yes' | 'no' | 'unknown';
type CardType = 'creature' | 'artifact' | 'enchantment' | 'planeswalker' | 'land';

const CARD_TYPES: readonly CardType[] = ['artifact', 'creature', 'enchantment', 'planeswalker', 'land'];

/** A card ready for reading. */
interface Reading {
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

interface Removal {
  verb: 'destroy' | 'exile';
  types: readonly CardType[];
}

const tagged = (card: Reading, id: string): boolean => card.card.tags?.some((tag) => tag.id === id) ?? false;
const says = (card: Reading, pattern: RegExp): boolean => card.text !== null && pattern.test(card.text);
/** "no" when the loaded text has none of the wordings, "unknown" otherwise. Only for patterns that cover every one. */
const absentUnless = (card: Reading, anyWording: RegExp): Presence =>
  card.text !== null && !anyWording.test(card.text) ? 'no' : 'unknown';

// Reading a card

/** A card's rules as the catalog has them: no text is null, or absent from a face. */
export interface RulesSource {
  oracleText: CardRules['oracleText'];
  faces: readonly { typeLine: string; oracleText?: string | null }[] | null;
}

const isCreature = (typeLine: string): boolean => /\bCreature\b/.test(typeLine);

/** How many faces a card's name or type line says it has: "Sorcery // Land" is two. */
const facesNamed = ({ name, typeLine }: { name?: string; typeLine: string }): number =>
  Math.max(typeLine.split(' // ').length, name?.split(' // ').length ?? 1);

/**
 * The text the sentences read, every face's joined by newlines. '' is a card verified to have none: no text, no keywords,
 * no functional tag naming an ability, and a creature, the only kind of card printed blank. Null is text that should be
 * there and isn't, or hasn't loaded, so nothing is ever read from its silence: a face the card is named for and the
 * rules don't bring is such text. A blank face beside a printed one is believed only of a creature, and only when every
 * keyword the card has is printed on another face.
 */
export function sentenceText(
  card: Pick<SentenceCard, 'typeLine' | 'keywords' | 'tags'> & { name?: string },
  rules: RulesSource | null | undefined,
): string | null {
  if (!rules) return null;
  const faces = rules.faces ?? [];
  if (facesNamed(card) > 1 && faces.length < facesNamed(card)) return null;
  const textless = card.keywords.length === 0 && card.tags?.length === 0;
  if (faces.length === 0) return rules.oracleText || (textless && isCreature(card.typeLine) ? '' : null);
  const texts: string[] = [];
  for (const { oracleText } of faces) {
    if (typeof oracleText !== 'string') return null;
    texts.push(oracleText);
  }
  const joined = texts.join('\n');
  const blank = faces.filter((face) => face.oracleText === '');
  if (blank.length === 0) return joined;
  if (!blank.every((face) => isCreature(face.typeLine))) return null;
  if (blank.length === faces.length) return textless ? '' : null;
  const printed = joined.toLowerCase();
  return card.keywords.every((keyword) => printed.includes(keyword.toLowerCase())) ? joined : null;
}

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function ownText(card: SentenceCard): string | null {
  if (card.text === null) return null;
  const names = card.name.split(' // ').flatMap((face) => [face, face.split(', ')[0] ?? face]);
  // Only where a pattern reads it: a card named "Exile" keeps its verb.
  const pattern = new RegExp(`(?<!\\w)(?:${names.map(escaped).join('|')})(?= (?:enters|costs|can't|without)\\b|'s mana cost)`, 'g');
  return withoutReminders(card.text).replace(pattern, '~');
}

const REMOVAL_CLAUSE =
  /\b(destroy|exile)s? (?=(?:up to (?:one|two|three|four|five|x) )?(?:all|each|any number of|another|other|target|one|two|three|x)\b)([^.;:•\n]*)/gi;
/** Where the object of "destroy" or "exile" ends. */
const OBJECT_END =
  /\b(?:with|without|that|which|unless|if|until|then|and you|and its|and (?:put|create|draw|gain|lose|return)|its controller|from|of)\b/i;
/** An object that isn't a permanent on someone else's side: a card in another zone, a token, one of your own. */
const NOT_REMOVAL = /\b(?:cards?|tokens?|spells?|graveyards?|you control|you own)\b/i;

function typesIn(object: string): CardType[] {
  const lower = object.toLowerCase();
  const excluded = new Set([...lower.matchAll(/\bnon[- ]?(creature|artifact|enchantment|planeswalker|land)\b/g)].map((m) => m[1]));
  // "Destroy target artifact creature" reaches some creatures, not artifacts at large.
  const words = lower.replace(/\bnon[- ]?[a-z]+/g, '').replace(/\b(?:artifact|enchantment|land) (?=creatures?\b)/g, '');
  const named: Record<CardType, RegExp> = {
    creature: /\bcreatures?\b/,
    artifact: /\b(?:artifacts?|equipment|vehicles?)\b/,
    enchantment: /\b(?:enchantments?|auras?)\b/,
    planeswalker: /\bplaneswalkers?\b/,
    land: /\blands?\b/,
  };
  const any = /\bpermanents?\b/.test(words);
  // "Destroy target black permanent" hardly ever finds a land.
  if (any && /\b(?:white|blue|black|red|green|multicolou?red|monocolou?red)\b/.test(words)) excluded.add('land');
  return CARD_TYPES.filter((type) => !excluded.has(type) && (any || named[type].test(words)));
}

/** Which types these reach is chosen elsewhere in the text (Season of Gathering), so none is claimed. */
const TYPE_CHOSEN_ELSEWHERE = /\bpermanents? of (?:the chosen|that) (?:card )?type\b/i;
/** Lands have no colour and mana value 0, so a removal limited by either hardly ever finds one. */
const MISSES_LANDS = /\bone or more colors\b|\bmana value [1-9]\d* or greater\b/i;

/** Exiled and then handed back: a flicker, not removal. */
const RETURNS_WHAT_IT_EXILED = /\breturn (?:it|them|that card|those cards|that permanent|that creature)\b[^.]*\bto the battlefield/i;

function removalsIn(text: string | null): Removal[] {
  if (text === null) return [];
  return [...text.matchAll(REMOVAL_CLAUSE)].flatMap((match) => {
    const clause = match[2] ?? '';
    const object = clause.split(OBJECT_END)[0] ?? '';
    if (NOT_REMOVAL.test(object) || TYPE_CHOSEN_ELSEWHERE.test(clause)) return [];
    const types = typesIn(object).filter((type) => type !== 'land' || !MISSES_LANDS.test(clause));
    const verb = match[1]?.toLowerCase() === 'destroy' ? 'destroy' : 'exile';
    if (verb === 'exile' && RETURNS_WHAT_IT_EXILED.test(text)) return [];
    return types.length > 0 ? [{ verb, types }] : [];
  });
}

function read(card: SentenceCard, label: string): Reading {
  const text = ownText(card);
  const frontType = card.typeLine.split(' // ')[0] ?? card.typeLine;
  return {
    card,
    label,
    text,
    lines: text?.split('\n') ?? [],
    frontType,
    land: isFrontLand(card.typeLine),
    permanent: !/\b(?:Instant|Sorcery)\b/.test(frontType),
    removals: removalsIn(text),
    sweeper:
      card.text !== null && card.tags?.some((tag) => tag.id === SWEEPER_TAG_ID)
        ? classifySweeper({ typeLine: card.typeLine, keywords: card.keywords, text: card.text })
        : null,
  };
}

const shortName = (name: string): string => (name.split(' // ')[0] ?? name).split(', ')[0] ?? name;
const possessive = (card: Reading): string => (card.label.endsWith('s') ? `${card.label}'` : `${card.label}'s`);

/**
 * A sentence whose subject is the card going in: `rest` follows its name. A long name gives way to "It", or to "This one"
 * where the sentence also names the other card and "It" could be either.
 */
function aboutIncoming(incoming: Reading, rest: string, other?: Reading): string {
  const named = `${incoming.label} ${rest}`;
  const fits = named.length <= MAX_SENTENCE_CHARS || incoming.label.length <= SHORT_NAME_CHARS;
  return fits ? named : `${other ? 'This one' : 'It'} ${rest}`;
}

// Mass removal

const OPPONENTS_ONLY: readonly RegExp[] = [
  /\b(?:destroys?|exiles?|return) (?:all|each) (?![^.]*\bcards?\b)(?:(?!\byou (?:both )?(?:control|own)\b)[^.])*?\b(?:you don't control|your opponents control|target opponent controls)/i,
  /\bdamage to (?:all|each) (?!opponent)[^.]*?\b(?:you don't control|your opponents control|target opponent controls)/i,
  /\bdamage to each opponent and each creature (?:and (?:each )?planeswalker )?they control/i,
  /(?:\bcreatures|\beach creature) (?:your opponents control|you don't control) gets? -(?:\d+|X)\/-(?:[1-9]\d*|X)/i,
  /-1\/-1 counter on each creature (?:you don't control|your opponents control)/i,
];
/** With overload, "target … you don't control" reads "each …". */
const OVERLOADED_OPPONENTS_ONLY =
  /\b(?:destroy|exile|return|damage to|gets -)[^.]*?\btarget [^.]*?\b(?:you don't control|your opponents control)/i;
/** Unrestricted wipes, which hit your own side too. */
const EVERY_SIDE: readonly RegExp[] = [
  /\b(?:destroy|exile|return) all (?:other )?(?:creatures|nonland permanents|permanents)(?=[.,]| and | to their owners' hands|$)/i,
  /\bdamage to each (?:other )?creature(?=[.,]| and |$)/i,
  /\b(?:all|each) (?:other )?creatures? gets? -(?:\d+|X)\/-(?:[1-9]\d*|X)/i,
];
const SPARES_SOMEONE = /you don't control|opponents? controls?|player controls|you control|except|other than/i;
/**
 * Any wording that could reach more than one card. A card with none of these is not a board wipe. Plural nouns are
 * enough to leave it unknown: "destroy the rest", "sacrifices them" and "creatures get +1/-1" are all sweeps.
 */
const MAY_HIT_MANY =
  /\b(?:all|each|overload|cascade|storm|any number|rest|them|cop(?:y|ies)|creatures|permanents|artifacts|enchantments|planeswalkers|lands|tokens)\b|gets? [+-](?:\d+|X)\/-|gets? -|-1\/-1 counter|\bup to (?:two|three|four|five|six|x)\b|\b(?:target|that) player\b/i;
function opponentsOnlyWipe(card: Reading): string | null {
  if (card.text === null) return null;
  const overloaded = card.card.keywords.includes('Overload') || /^overload\b/im.test(card.text);
  for (const pattern of overloaded ? [...OPPONENTS_ONLY, OVERLOADED_OPPONENTS_ONLY] : OPPONENTS_ONLY) {
    const match = pattern.exec(card.text);
    if (match) return match[0];
  }
  return null;
}

const everySideWipe = (card: Reading): boolean =>
  card.text !== null &&
  card.text.split(/(?<=\.)\s+|\n/).some((sentence) => !SPARES_SOMEONE.test(sentence) && EVERY_SIDE.some((p) => p.test(sentence)));

/**
 * Only what Deck impact counts as a board wipe (`coverage.ts`: the sweeper tag, and text that proves it broad) is
 * called one, so the two never differ. A tagged card of another kind is never proof against one: thirteen damage or a
 * choice of modes may clear the board too.
 */
function isWipe(card: Reading): Presence {
  if (tagged(card, SWEEPER_TAG_ID)) return card.sweeper?.kind === 'broad' ? 'yes' : 'unknown';
  // Text that reads like a wipe without the tag, or tags not in yet: neither a wipe nor proof that it isn't one.
  const worded = opponentsOnlyWipe(card) !== null || everySideWipe(card);
  return worded || card.card.tags === null ? 'unknown' : absentUnless(card, MAY_HIT_MANY);
}

/** Mass removal whose kind the text proves. */
const sweeps = (card: Reading): boolean => card.sweeper !== null && card.sweeper.kind !== 'unclear';

// What a damage-based or bouncing sweeper does, in the card's own numbers

const DEALS =
  /\bdeals (\d+|X) damage to (?:each (?:opponent and each )?(other )?creature(?: and (?:each )?planeswalker)?( your opponents control| you don't control| they control)?)(?: and each player)?(?=[.,]| and |$)/i;
const SHRINKS_ALL = /\b(?:all|each) (other )?creatures? gets? -(\d+|X)\/-\2(?![\dX])/i;
const SHRINKS_THEIRS = /\bcreatures (?:your opponents control|you don't control) gets? -(\d+|X)\/-\1(?![\dX])/i;
/** Paid for, so it happens when its player likes, or not at all. */
const ACTIVATED = /^[^"\n]*:/;

interface Sweep {
  /** Follows the card's name: "deals 13 damage to each creature". */
  says: string;
  /** The damage to every creature, where the text gives one number for it, and how the card comes to deal it. */
  damage: { amount: number; verb: 'deals' | 'can deal' } | null;
}

/** Only what the text says in so many words: a narrower sweep ("each non-Dragon creature") gets no sentence. */
function sweepOf(card: Reading): Sweep | null {
  const { sweeper } = card;
  if (sweeper?.kind === 'bounce') {
    return { says: `${sweeper.optional ? 'can return' : 'returns'} many permanents at once`, damage: null };
  }
  if (sweeper?.kind !== 'damage') return null;
  for (const line of card.lines) {
    const can = sweeper.optional || ACTIVATED.test(line);
    const upTo = sweeper.magnitude?.upTo === true;
    const amount = (printed: string) => (upTo ? `up to ${sweeper.magnitude?.amount}` : printed);
    const dealt = DEALS.exec(line);
    if (dealt) {
      const whom = dealt[3]?.trim();
      // "they control" is every opponent's only when the text names the opponents.
      if (whom === 'they control' && !/\beach opponent and\b/i.test(dealt[0])) continue;
      const whose = whom === undefined ? '' : ' your opponents control';
      const number = Number(dealt[1]);
      const verb = can || upTo ? 'can deal' : 'deals';
      return {
        says: `${verb} ${amount(dealt[1]!)} damage to each ${dealt[2] ?? ''}creature${whose}`,
        damage: whom === undefined && !upTo && Number.isFinite(number) ? { amount: number, verb } : null,
      };
    }
    const all = SHRINKS_ALL.exec(line);
    const theirs = all ? null : SHRINKS_THEIRS.exec(line);
    const found = all?.[2] ?? theirs?.[1];
    if (found !== undefined) {
      const whom = all ? `${all[1] ? 'other' : 'all'} creatures` : "your opponents' creatures";
      return { says: `${can ? 'can give' : 'gives'} ${whom} -${found}/-${found}`, damage: null };
    }
  }
  return null;
}

const sweepRule: Rule = (outgoing, incoming) => {
  const out = sweepOf(outgoing);
  const into = sweepOf(incoming);
  if (out && into) {
    const [was, is] = [out.damage, into.damage];
    if (was && is && was.amount !== is.amount) {
      const text = aboutIncoming(incoming, `${is.verb} ${is.amount} damage; ${outgoing.label} ${was.verb} ${was.amount}.`, outgoing);
      return [{ key: 'sweep', text, kind: is.amount > was.amount ? 'gain' : 'lose', evidence: 'verified' }];
    }
    if (out.says === into.says) return [];
  }
  const tell = (key: string, card: Reading, sweep: Sweep, kind: Sentence['kind']): Sentence => ({
    key,
    text: `${card.label} ${sweep.says}.`,
    kind,
    evidence: 'attributed',
  });
  // Beside another sweeper neither is a gain or a loss: they are two ways of doing it. The card leaving is not told
  // beside another damage-based one whose number the text doesn't give.
  return [
    ...(into ? [tell('sweep', incoming, into, sweeps(outgoing) ? 'fact' : 'gain')] : []),
    ...(out && (into || incoming.sweeper?.kind !== 'damage') ? [tell('sweep-out', outgoing, out, sweeps(incoming) ? 'fact' : 'lose')] : []),
  ];
};

/** What a mode picks creatures by, so the others stay. Colour, flying and the like are too narrow to say this of. */
const PICKED_BY: Partial<Record<SweeperRestriction, string>> = {
  'mana value': 'mana value',
  power: 'power',
  toughness: 'toughness',
  type: 'type',
};
const pickedBy = (card: Reading): string | undefined => card.sweeper?.modePicks.map((pick) => PICKED_BY[pick]).find(Boolean);
/** What stays when a mode does the picking; where the two modes are opposites and only one may happen, what each takes. */
function modesSpare(card: Reading): string {
  const opposed = card.sweeper?.kind === 'selective' ? opposedModes(card.text) : null;
  return opposed
    ? `${card.label} destroys only ${opposed.kind} or only ${opposed.rest} creatures.`
    : `${card.label} can spare creatures by ${pickedBy(card)}.`;
}

/** "each nonartifact creature", "Nonblack creatures get": the words a sweep leaves out. */
const LEFT_OUT = /\b(?:(?:all|each) (?:other )?((?:non-?[\w-]+,? )+)(creature|permanent)s?\b|((?:non-?[\w-]+,? )+)(creature)s gets? -)/i;
const LEFT_OUT_AFTER = /\b(?:all|each) (?:nonland )?(creature|permanent)s? that (?:aren't|isn't|'s not) (legendary|historic)\b/i;

/** What a sweep that is no board wipe leaves standing, where the text says it in so many words. */
function leftStanding(card: Reading): string | null {
  // A mode may take what another leaves.
  if (card.sweeper?.kind !== 'selective' || says(card, MODE_BULLET)) return null;
  if (says(card, /\bcreatures that aren't of the chosen type\b/i)) return 'creatures of the chosen type';
  if (says(card, /\bexcept for commanders\b/i)) return 'commanders';
  const after = card.text?.match(LEFT_OUT_AFTER);
  if (after) return `${after[2]} ${after[1]}s`;
  const found = card.text?.match(LEFT_OUT);
  if (!found) return null;
  const noun = (found[2] ?? found[4])!.toLowerCase();
  const words = (found[1] ?? found[3])!
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((word) => word.replace(/^non-?/i, ''))
    .filter((word) => !/^(?:land|creature)$/i.test(word));
  if (words.length === 0) return null;
  if (words.length === 1 && words[0] === 'token') return noun === 'creature' ? 'creature tokens' : 'tokens';
  const what = words.join(' and ');
  return what === 'artifact' && noun === 'permanent' ? 'artifacts' : `${what} ${noun}s`;
}

/** What follows the card's name: "spares artifact creatures", after its number where it only damages or shrinks. */
function leftStandingWords(card: Reading): string | null {
  const left = leftStanding(card);
  if (left === null || !card.sweeper) return null;
  const amount = sweeperAmount(card.sweeper);
  if (amount === null) return `spares ${left}`;
  const [does, can] = card.sweeper.shrinks ? ['gives', 'can give'] : ['deals', 'can deal'];
  return `${card.sweeper.optional ? can : does} ${amount} and spares ${left}`;
}

/** "Exile all white creatures.", "Destroy all creatures with toughness 4 or greater.": a whole sentence naming what it takes. */
const TAKES_ONLY =
  /(?:^|[.,:] |\n)(destroy|exile) all ((?:(?:white|blue|black|red|green|multicolored|monocolored|colorless|artifact|enchantment|legendary|tapped|untapped|attacking|blocking) )+creatures|creatures (?:with|without) [^.,]+)\./i;
/** Points at something said elsewhere, so the words don't stand alone. */
const POINTS_ELSEWHERE = /\b(?:this|that|those|chosen|its|their|it)\b/i;

/** What a sweep that takes one kind of creature takes, in the card's words; never of a card with other modes or loyalty abilities. */
function takesOnly(card: Reading): string | null {
  if (card.sweeper?.kind !== 'selective' || says(card, MODE_BULLET) || card.frontType.includes('Planeswalker')) return null;
  const [, verb, what] = card.text?.match(TAKES_ONLY) ?? [];
  return verb && what && !POINTS_ELSEWHERE.test(what) ? `only ${verb.toLowerCase()}s ${what}` : null;
}

const leftStandingRule: Rule = (outgoing, incoming) => {
  const [was, is] = [outgoing, incoming].map((card) => leftStandingWords(card) ?? takesOnly(card)) as [string | null, string | null];
  if (was === is) return [];
  const tell = (key: string, card: Reading, words: string | null): Sentence[] =>
    words === null ? [] : [{ key, text: `${card.label} ${words}.`, kind: 'fact', evidence: 'attributed' }];
  return [...tell('left', incoming, is), ...tell('left-out', outgoing, was)];
};

const MODE_BULLET = /^(?:•|\+ \{)/m;
/** Every graveyard, or all of them at once: not one player's, nor only the creature cards in them. */
const EXILES_GRAVEYARDS =
  /\bexiles? (?:all (?:creatures and )?(?:opponents' )?graveyards\b|[^.]*?\ball cards from all (?:hands and )?graveyards\b)/i;
const exilesGraveyards = (card: Reading): Presence => (says(card, EXILES_GRAVEYARDS) ? 'yes' : absentUnless(card, /graveyard/i));
const alsoGraveyards = (card: Reading): string => `${card.label} ${says(card, MODE_BULLET) ? 'can also exile' : 'also exiles'} graveyards.`;

/** "no" is printed proof that it hits your side too, not the lack of a one-sided wording (nor of the tag). */
function sparesYourSide(card: Reading): Presence {
  const oneSided = opponentsOnlyWipe(card) !== null;
  const symmetric = everySideWipe(card);
  if (oneSided === symmetric) return 'unknown';
  return oneSided ? 'yes' : 'no';
}

/** "creatures" or the whole "side", from the words of the one-sided clause. */
function sparedThing(card: Reading): 'creatures' | 'side' {
  const clause = opponentsOnlyWipe(card) ?? '';
  return /creature/i.test(clause) && !/permanent/i.test(clause) ? 'creatures' : 'side';
}

const isRemoval = (card: Reading): boolean => card.removals.length > 0 || tagged(card, SWEEPER_TAG_ID) || tagged(card, SPOT_REMOVAL_TAG_ID);
/**
 * Wording that lets one removal card take more than one thing: several targets, several modes at once, a split, or a
 * keyword whose copies or sacrifices show only in its reminder.
 */
const MORE_THAN_ONE =
  /\bchoose (?:one or more|one or both|two|three|up to)\b|\bup to (?:one|two|three|four|five|six|seven|x|\d+)\b|\bany number of\b|\bother target\b|\btargets\b|\bdivided\b|\bfor each\b|\b(?:casualty|replicate|conspire|demonstrate|gravestorm|annihilator)\b/i;
/** Says "target" exactly once and nothing that multiplies it (not Decimate, which names four). */
const aimsAtOne = (card: Reading): boolean =>
  card.text !== null && card.text.match(/\btarget\b/gi)?.length === 1 && !MORE_THAN_ONE.test(card.text);
const removesOne = (card: Reading): boolean => isRemoval(card) && isWipe(card) === 'no' && aimsAtOne(card);

// Speed and costs

function instantSpeed(card: Reading): Presence {
  if (card.land) return 'unknown';
  if (/\bInstant\b/.test(card.frontType) || card.card.keywords.includes('Flash')) return 'yes';
  if (card.card.typeLine.includes('Instant')) return 'unknown';
  // The raw text: offering only says "as though it had flash" in its reminder.
  return card.card.text !== null && !/\bflash\b/i.test(card.card.text) ? 'no' : 'unknown';
}

const COST_SELF = /\b(?:this spell|~) costs [^.]*?\bless to cast/i;
const COST_KEYWORD_LINE = /^(?:[\w' ]+[,;] )*(affinity for [\w' ]+?|convoke|delve|improvise|undaunted)(?=[,;.]|$)/im;
/** Every way a card can be printed to take less mana than its cost shows, alternative costs included, to be safe. */
const ANY_LOWER_PAYMENT =
  /\bcosts?\b[^.]*\bless\b|\b(?:affinity|convoke|delve|improvise|undaunted|assist|offering|emerge|waterbend|harmonize|evoke|dash|blitz|miracle|madness|spectacle|surge|prowl|freerunning|warp|sneak|mayhem|web-slinging|impending|foretell|suspend|flashback|plot|prototype|morph|disguise|escape|ninjutsu)\b|rather than pay|without paying/i;

/** Phyrexian mana is paid with life, and only its reminder text shows in the rules text. */
const PHYREXIAN_MANA = /\{[WUBRGC]\/(?:[WUBRG]\/)?P\}/;

function reducesItsCost(card: Reading): Presence {
  if (card.land) return 'unknown';
  if (says(card, COST_SELF) || says(card, COST_KEYWORD_LINE)) return 'yes';
  return PHYREXIAN_MANA.test(card.card.text ?? '') ? 'unknown' : absentUnless(card, ANY_LOWER_PAYMENT);
}

const costKeyword = (card: Reading): string | null => card.text?.match(COST_KEYWORD_LINE)?.[1]?.toLowerCase() ?? null;

function costCondition(card: Reading): string | null {
  const condition = card.text?.match(/\bless to cast (for each [^.]+)\./i)?.[1];
  return condition !== undefined && condition.length <= MAX_CONDITION_CHARS ? condition : null;
}

const FREE_CAST = /\byou may cast (?:this spell|~) without paying its mana cost/i;
const OTHER_COST = /\brather than pay (?:this spell's|~'s) mana cost/i;

/** Never "no": there are too many keyword forms to prove a card has no other cost. */
const hasAlternativeCost = (card: Reading): Presence => (says(card, FREE_CAST) || says(card, OTHER_COST) ? 'yes' : 'unknown');

// Repeating, mana, cards, protection

/** A line that works more than once: a trigger, a paid ability, or a loyalty ability that doesn't spend loyalty. */
const REPEATING_LINE = /^(?:[^\n":]{0,40}— )?(?:whenever\b|at the beginning of (?:your|each)\b|\{[^":]*:|\+(?:\d+|X):|0:)/i;
/**
 * Removal aimed at something. Damage a card deals to you doesn't count, nor damage that can only reach a player
 * ("to target opponent"); "target player or planeswalker" can remove a planeswalker.
 */
const AIMED_REMOVAL =
  /\b(?:(?:destroy|exile) (?:up to \w+ )?(?:another )?target|destroy (?:all|each)|damage (?:equal to [^.]*? )?to (?!(?:up to \w+ )?(?:other )?target (?:opponent|player)s?\b(?! or ))(?:any|target|each creature|up to))\b/i;

/** Needs both the tag and a line of the text that repeats. Never "no". */
function repeats(card: Reading, tagId: string, verb: RegExp): Presence {
  const found =
    card.permanent &&
    tagged(card, tagId) &&
    card.lines.some((line) => REPEATING_LINE.test(line) && verb.test(line) && !/sacrifice (?:this|~)/i.test(line));
  return found ? 'yes' : 'unknown';
}

const LAND_TO_BATTLEFIELD = /search your library for [^.]*?\b(?:land|forest|island|swamp|mountain|plains)\b[^.]*?\bonto the battlefield/i;

/** The costs of the card's own abilities that tap it for mana; a quoted ability belongs to something else. */
const manaTapCosts = (card: Reading): string[] =>
  card.lines.flatMap((line) => {
    const [cost = '', effect = ''] = line.split(':');
    return card.permanent && cost.includes('{T}') && !cost.includes('"') && /^ add\b/i.test(effect) ? [cost] : [];
  });

/** A tap ability that survives being used, or a land fetched onto the battlefield. */
const keepsMakingMana = (card: Reading): boolean =>
  says(card, LAND_TO_BATTLEFIELD) || manaTapCosts(card).some((cost) => !/sacrifice/i.test(cost));

/** A basic land type taps for mana by rule, with nothing but reminder text to say so. */
const tapsForMana = (card: Reading): boolean =>
  manaTapCosts(card).length > 0 || (card.land && /\b(?:Plains|Island|Swamp|Mountain|Forest)\b/.test(card.frontType));

const ADDS_MANA = /\badd (?:\{[WUBRGCS\d]\}|(?:one|two|three|four|five|six|seven|x) mana|an amount of)/i;

/** A spell that adds mana as it resolves. Abilities in quotes belong to tokens or other permanents, not to the spell. */
const makesManaOnce = (card: Reading): boolean =>
  !card.permanent &&
  !card.card.typeLine.includes('Land') &&
  !keepsMakingMana(card) &&
  ADDS_MANA.test(card.text?.replace(/"[^"]*"/g, '') ?? '');

const DRAWS =
  /(?:^|[.,:—•] |\bthen |\band |\byou (?:may )?)draw (?:a|an|one|two|three|four|five|six|seven|x|\d+|that many) (?:additional )?cards?\b/im;
const EXILES_TOP_TO_PLAY = /exile the top [^.]*\bof your library\b[\s\S]*?\byou may (?:play|cast)\b/i;
const SHORT_WINDOW = /\bthis turn\b|until (?:the )?end of (?:this |your next |the )?turn|until your next (?:end step|turn)/i;

/** Both in one paragraph, so another ability's "this turn" doesn't count. */
const lendsCards = (card: Reading): boolean => card.lines.some((line) => EXILES_TOP_TO_PLAY.test(line) && SHORT_WINDOW.test(line));

const PROTECTION_WORDS = '(?:hexproof|indestructible|shroud|protection from)';
/** All your creatures or permanents: "Human creatures you control" or "equipped creatures you control" don't count. */
const PROTECTS_TEAM = new RegExp(
  `(?:^|[.,:—•] |\\byou and |\\ball )(?:other )?(?:creatures|permanents) you control (?:(?:gain|have)\\b[^.]*?${PROTECTION_WORDS}|phase out)`,
  'im',
);
const PROTECTS_TARGET = new RegExp(`\\btarget (?:(?!opponent)[^.])*?\\b(?:gains? [^.]*?${PROTECTION_WORDS}|phases out)`, 'i');

const teamProtection = (card: Reading): string => `${card.label} can protect your whole team.`;

const protectsOne = (card: Reading): boolean =>
  says(card, PROTECTS_TARGET) && !says(card, /\b(?:creatures|permanents) you control\b|\beach (?:creature|permanent)\b/i);

// Graveyards, counters, cascade, tapped

const FROM_GRAVEYARD =
  /\b(?:return|put) (?:up to \w+ )?(?:another |other )?(?:target|all|each|a|an|one|two|three|x) [^.]*?\bcards?\b[^.]*?\bfrom (?:your|a|any|each|their|an opponent's) graveyards? (?:to (?:your hand|the battlefield|their owners?' hands?)|onto the battlefield)/i;
/** Every wording and keyword that can get a card back, the self-returning keywords included, to be safe. */
const ANY_WAY_BACK =
  /graveyard|\bdies\b|\bdied\b|\bmill|return (?:it|that card|them|this card)|\b(?:soulshift|unearth|dredge|recover|encore|embalm|eternalize|escape|retrace|jump-start|disturb)\b/i;

const bringsBack = (card: Reading): Presence => (says(card, FROM_GRAVEYARD) ? 'yes' : absentUnless(card, ANY_WAY_BACK));

function cantBeCountered(card: Reading): Presence {
  if (card.land) return 'unknown';
  if (says(card, /(?:^|\.\s)(?:this spell|~) can't be countered/im)) return 'yes';
  return absentUnless(card, /can't be countered|split second/i);
}

/** How many cascades the card's own keyword lines list: "Cascade, cascade" is two, granting cascade is none. */
function cascadeCount(card: Reading): number {
  return card.lines
    .map((line) => line.split(/[,;]/).map((item) => item.trim().toLowerCase()))
    .filter((items) => items.every((item) => item.split(' ').length <= 3))
    .flat()
    .filter((item) => item === 'cascade').length;
}

function hasCascade(card: Reading): Presence {
  const listed = card.card.keywords.includes('Cascade');
  if (cascadeCount(card) > 0 || (card.text === null && listed)) return 'yes';
  return listed ? 'unknown' : absentUnless(card, /\bcascade\b/i);
}

const TIMES = ['once', 'twice', 'three times', 'four times'];
const times = (count: number): string => TIMES[count - 1] ?? `${count} times`;

const ENTERS_TAPPED =
  /^(?:this (?:land|artifact|creature|enchantment|permanent)|~) enters(?: the battlefield)? tapped(?:\.| and | with )/im;

/** Unconditional only. A spell with a tapped land on its back is "unknown", as are "unless" and "if you don't". */
function entersTapped(card: Reading): Presence {
  if (!card.permanent || (!card.land && card.card.typeLine.includes('Land'))) return 'unknown';
  if (says(card, ENTERS_TAPPED)) return 'yes';
  return absentUnless(card, /\benters?\b[^.]*\btapped\b/i);
}

// The table

type Rule = (outgoing: Reading, incoming: Reading) => Sentence[];

interface Property {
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

function property(p: Property): Rule {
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
function contrast(c: {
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

/** Words that show a card might reach a type: with none of them in its text, it can't destroy or exile one. */
const COULD_REACH: Record<CardType, (text: string) => boolean> = {
  creature: (t) =>
    /\b(?:creatures?|permanents?|damage)\b|any (?:other )?target/i.test(t) || /\b(?:[Dd]estroy|[Ee]xile) (?:all|each|target) [A-Z]/.test(t),
  artifact: (t) => /\b(?:artifacts?|equipment|vehicles?|treasures?|permanents?)\b/i.test(t),
  enchantment: (t) => /\b(?:enchantments?|auras?|sagas?|shrines?|curses?|permanents?)\b/i.test(t),
  planeswalker: (t) => /\b(?:planeswalkers?|permanents?)\b|any (?:other )?target/i.test(t),
  land: (t) => /\b(?:lands?|permanents?|forests?|islands?|swamps?|mountains?|plains)\b/i.test(t),
};

/** "Nonland permanent" says it can't reach lands, so those words are no sign that it might. */
const withoutExcluded = (text: string, type: CardType): string =>
  text.replace(new RegExp(`\\bnon[- ]?${type}(?:, non[a-z]+)* permanents?\\b`, 'gi'), '');

const typeList = (types: readonly CardType[]): string => {
  const words = types.map((type) => `${type}s`);
  const last = words.pop() ?? '';
  return words.length > 0 ? `${words.join(', ')} and ${last}` : last;
};

const listed = (types: readonly CardType[]): string => (types.length > MAX_TYPES_LISTED ? 'more kinds of permanents' : typeList(types));

const reachOf = (card: Reading): CardType[] => CARD_TYPES.filter((type) => card.removals.some((r) => r.types.includes(type)));

/** Whether nothing in the card's text could take off a permanent of this type. */
const cantReach = (card: Reading, type: CardType): boolean => card.text !== null && !COULD_REACH[type](withoutExcluded(card.text, type));

/** Whether `types` is everything the card could remove, by its text. */
const isWholeReach = (card: Reading, types: readonly CardType[]): boolean =>
  CARD_TYPES.every((type) => types.includes(type) || cantReach(card, type));

/**
 * The card types two removal spells destroy or exile, said as what each removes: never as what one can't, since card
 * types overlap (Shatter destroys an artifact creature). Both must be removal.
 */
const targetTypes: Rule = (outgoing, incoming) => {
  const out = reachOf(outgoing);
  const into = reachOf(incoming);
  if (out.length === 0 || into.length === 0) return [];
  const gained = into.filter((type) => !out.includes(type));
  const lost = out.filter((type) => !into.includes(type));
  if (gained.length === 0 && lost.length === 0) return [];

  // Each removes something the other doesn't: neither reaches more, so both are told as they are.
  if (gained.length > 0 && lost.length > 0) {
    // A list reads as the whole of what a card removes. Where one might not be, only what each can do is said: Abrade
    // also burns creatures, so "Abrade removes artifacts" would leave that out.
    const whole = isWholeReach(outgoing, out) && isWholeReach(incoming, into);
    let rest: string;
    if (!whole) rest = `can remove ${listed(gained)}. ${outgoing.label} can remove ${listed(lost)}.`;
    else if (into.length > MAX_TYPES_LISTED && out.length > MAX_TYPES_LISTED)
      rest = `removes different kinds of permanents than ${outgoing.label}.`;
    else rest = `removes ${listed(into)}. ${outgoing.label} removes ${listed(out)}.`;
    const text = aboutIncoming(incoming, rest, outgoing);
    return [{ key: 'targets', text, kind: 'fact', evidence: whole ? 'verified' : 'attributed' }];
  }

  const gains = gained.length > 0;
  const [bigger, smaller] = gains ? [incoming, outgoing] : [outgoing, incoming];
  const [more, fewer] = gains ? [into, out] : [out, into];
  const key = gains ? 'targets-gain' : 'targets-lose';
  const kind = gains ? 'gain' : 'lose';
  // "Only" is said of the smaller list when nothing in that card's text could reach past it.
  if (!isWholeReach(smaller, fewer)) {
    const rest = `can remove ${typeList(gains ? gained : lost)}.`;
    const text = gains ? aboutIncoming(incoming, rest) : `${bigger.label} ${rest}`;
    return [{ key, text, kind, evidence: 'attributed' }];
  }
  let rest: string;
  if (fewer.length > MAX_TYPES_LISTED) rest = `removes ${gains ? 'more' : 'fewer'} kinds of permanents than ${outgoing.label}.`;
  else if (gains) rest = `removes ${listed(more)}. ${outgoing.label} removes only ${typeList(fewer)}.`;
  else rest = `removes only ${typeList(fewer)}. ${outgoing.label} removes ${listed(more)}.`;
  return [{ key, text: aboutIncoming(incoming, rest, outgoing), kind, evidence: 'verified' }];
};

const bothSweep = (a: Reading, b: Reading): boolean => sweeps(a) && sweeps(b);
/** Beside another sweeper whose own sentence tells them apart, "is a board wipe" would say nothing. */
const wipeGoesWithoutSaying = (a: Reading, b: Reading): boolean =>
  bothSweep(a, b) && [a, b].some((card) => card.sweeper?.kind !== 'broad' && (sweepOf(card) !== null || pickedBy(card) !== undefined));
const bothRemoval = (a: Reading, b: Reading): boolean => isRemoval(a) && isRemoval(b);
const neitherLand = (a: Reading, b: Reading): boolean => !a.land && !b.land;
/** An ability with a cost before its colon, which mostly works at instant speed however slowly the card is cast. */
const activates = (card: Reading): boolean => card.permanent && says(card, /^[^"\n]*:/m);
/** Casting speed is worth comparing unless the slower card does its work through an activated ability (Strionic Resonator). */
const speedTells = (a: Reading, b: Reading): boolean =>
  neitherLand(a, b) && ![a, b].some((card) => instantSpeed(card) !== 'yes' && activates(card));

const destroys = (card: Reading): boolean => card.removals.some((r) => r.verb === 'destroy');

/** Exile that hands the card back, when this card leaves or "until" it does: neither plain exile nor none. */
const GIVES_BACK =
  /\breturns? (?:the |that |those )?exiled cards?\b|\bput the exiled cards? (?:onto|into)\b|\b(?:returns?|put)\b[^.]*\bcards? (?:they own )?exiled with\b|\buntil [^.]*\bleaves the battlefield\b/i;

/** A card that destroys some things and exiles others is "unknown": neither wording would be true of it. */
function exilesPermanents(card: Reading): Presence {
  if (says(card, GIVES_BACK)) return 'unknown';
  if (card.removals.some((r) => r.verb === 'exile')) return destroys(card) ? 'unknown' : 'yes';
  return absentUnless(card, /\bexiles?\b|\bairbends?\b/i);
}

const cascadeRule: Rule = (outgoing, incoming) => {
  const out = cascadeCount(outgoing);
  const into = cascadeCount(incoming);
  if (out > 0 && into > 0 && out !== into) {
    const more = into > out;
    const text = aboutIncoming(incoming, `cascades ${times(into)}, not ${times(out)} like ${outgoing.label}.`, outgoing);
    return [{ key: 'cascade', text, kind: more ? 'gain' : 'lose', evidence: 'verified' }];
  }
  return property({
    key: 'cascade',
    detect: hasCascade,
    arrives: (has) =>
      cascadeCount(has) > 1 ? aboutIncoming(has, `cascades ${times(cascadeCount(has))} when you cast it.`) : 'You gain cascade.',
    leaves: (has) => `You lose ${possessive(has)} cascade.`,
    about: (has) => (cascadeCount(has) > 1 ? `${has.label} cascades ${times(cascadeCount(has))}.` : `${has.label} has cascade.`),
  })(outgoing, incoming);
};

/** In the design's order of importance, which is the order sentences come out in. */
const RULES: readonly Rule[] = [
  property({
    key: 'one-sided',
    detect: sparesYourSide,
    applies: bothSweep,
    arrives: (has, lacks) => aboutIncoming(has, `spares your ${sparedThing(has)}, unlike ${lacks.label}.`, lacks),
    leaves: (has, lacks) => aboutIncoming(lacks, `hits your ${sparedThing(has)} too, unlike ${has.label}.`, has),
    about: (has) => `${has.label} only hits your opponents' ${sparedThing(has)}.`,
  }),
  property({
    key: 'wipe',
    detect: isWipe,
    applies: (a, b) => !wipeGoesWithoutSaying(a, b),
    arrives: (has, lacks) =>
      removesOne(lacks)
        ? aboutIncoming(has, `is a board wipe. ${lacks.label} removes one thing at a time.`, lacks)
        : 'You gain a board wipe.',
    leaves: (has, lacks) =>
      removesOne(lacks)
        ? aboutIncoming(lacks, `removes one thing at a time. ${has.label} is a board wipe.`, has)
        : `You lose ${possessive(has)} board wipe.`,
    about: (has) => `${has.label} is a board wipe.`,
  }),
  sweepRule,
  property({
    key: 'spares',
    detect: (card) => (pickedBy(card) === undefined ? 'unknown' : 'yes'),
    // Never "no": the same words whatever the other card does.
    arrives: modesSpare,
    leaves: modesSpare,
    about: modesSpare,
  }),
  leftStandingRule,
  property({
    key: 'graveyards',
    detect: exilesGraveyards,
    applies: bothRemoval,
    arrives: alsoGraveyards,
    leaves: alsoGraveyards,
    about: alsoGraveyards,
  }),
  property({
    key: 'exile',
    detect: exilesPermanents,
    applies: bothRemoval,
    arrives: (has, lacks) =>
      destroys(lacks)
        ? aboutIncoming(has, 'exiles instead of destroying.')
        : aboutIncoming(has, `exiles what it removes, unlike ${lacks.label}.`, lacks),
    leaves: (has, lacks) =>
      destroys(lacks)
        ? aboutIncoming(lacks, 'destroys instead of exiling.')
        : aboutIncoming(lacks, `doesn't exile, unlike ${has.label}.`, has),
    about: (has) => `${has.label} exiles what it removes.`,
  }),
  targetTypes,
  property({
    key: 'instant',
    detect: instantSpeed,
    applies: speedTells,
    arrives: (has, lacks) => aboutIncoming(has, `can be cast at instant speed, unlike ${lacks.label}.`, lacks),
    leaves: (has, lacks) => aboutIncoming(lacks, `is cast at sorcery speed, unlike ${has.label}.`, has),
    about: (has) => `${has.label} can be cast at instant speed.`,
  }),
  property({
    key: 'cost-reduction',
    detect: reducesItsCost,
    applies: neitherLand,
    arrives: (has, lacks) => {
      const keyword = costKeyword(has);
      if (keyword !== null) return `You gain ${keyword}, a cost reduction.`;
      const condition = costCondition(has);
      return condition !== null
        ? aboutIncoming(has, `can cost less ${condition}.`)
        : aboutIncoming(has, `can cost less to cast, unlike ${lacks.label}.`, lacks);
    },
    leaves: (has) => `You lose ${possessive(has)} cost reduction.`,
    about: (has) => {
      const keyword = costKeyword(has);
      if (keyword !== null) return `${has.label} has ${keyword}, a cost reduction.`;
      const condition = costCondition(has);
      return `${has.label} can cost less ${condition ?? 'to cast'}.`;
    },
  }),
  property({
    key: 'alternative-cost',
    detect: hasAlternativeCost,
    applies: neitherLand,
    // Never "no", so only `about` is ever used.
    arrives: (has) => `${has.label} has another way to pay its cost.`,
    leaves: (has) => `${has.label} has another way to pay its cost.`,
    about: (has) =>
      says(has, FREE_CAST) ? `${has.label} can be cast without paying its mana cost.` : `${has.label} has another way to pay its cost.`,
  }),
  property({
    key: 'repeatable-removal',
    detect: (card) => repeats(card, REPEATABLE_REMOVAL_TAG, AIMED_REMOVAL),
    arrives: (has) => `${has.label} can remove things more than once.`,
    leaves: (has) => `${has.label} can remove things more than once.`,
    about: (has) => `${has.label} can remove things more than once.`,
  }),
  property({
    key: 'repeatable-draw',
    detect: (card) => repeats(card, REPEATABLE_DRAW_TAG, DRAWS),
    arrives: (has) => `${has.label} can draw cards more than once.`,
    leaves: (has) => `${has.label} can draw cards more than once.`,
    about: (has) => `${has.label} can draw cards more than once.`,
  }),
  contrast({
    key: 'mana',
    better: keepsMakingMana,
    worse: makesManaOnce,
    gain: (incoming, outgoing) => aboutIncoming(incoming, `keeps giving mana. ${outgoing.label} only adds it once.`, outgoing),
    lose: (incoming, outgoing) => aboutIncoming(incoming, `only adds mana once. ${outgoing.label} keeps giving it.`, outgoing),
  }),
  contrast({
    key: 'card-access',
    better: (card) => says(card, DRAWS) && !lendsCards(card),
    worse: (card) => lendsCards(card) && !says(card, DRAWS),
    gain: (incoming, outgoing) => aboutIncoming(incoming, `draws cards you keep. ${outgoing.label} only lends them.`, outgoing),
    lose: (incoming, outgoing) => aboutIncoming(incoming, `only lends you cards for a while. ${outgoing.label} draws them.`, outgoing),
  }),
  property({
    key: 'recursion',
    detect: bringsBack,
    arrives: (has, lacks) => aboutIncoming(has, `gets cards back from a graveyard, unlike ${lacks.label}.`, lacks),
    leaves: (has) => `You lose ${possessive(has)} way to get cards back.`,
    about: (has) => `${has.label} can bring cards back from a graveyard.`,
  }),
  contrast({
    key: 'protection',
    better: (card) => says(card, PROTECTS_TEAM),
    worse: protectsOne,
    gain: (incoming, outgoing) => aboutIncoming(incoming, `protects your whole team. ${outgoing.label} covers just one.`, outgoing),
    lose: (incoming, outgoing) => aboutIncoming(incoming, `only protects one. ${outgoing.label} covers your whole team.`, outgoing),
  }),
  property({
    key: 'team-protection',
    detect: (card) => (says(card, PROTECTS_TEAM) ? 'yes' : 'unknown'),
    // Beside a card that covers just one, the sentence above says it.
    applies: (a, b) => !protectsOne(a) && !protectsOne(b),
    // Never "no": there are too many wordings to prove a card protects nobody.
    arrives: teamProtection,
    leaves: teamProtection,
    about: teamProtection,
  }),
  property({
    key: 'uncounterable',
    detect: cantBeCountered,
    applies: neitherLand,
    arrives: (has, lacks) => aboutIncoming(has, `can't be countered, unlike ${lacks.label}.`, lacks),
    leaves: (has, lacks) => aboutIncoming(lacks, `can be countered. ${has.label} can't be.`, has),
    about: (has) => `${has.label} can't be countered.`,
  }),
  cascadeRule,
  property({
    key: 'enters-tapped',
    detect: entersTapped,
    // Between other permanents a turn's delay says little.
    applies: (a, b) => (a.land && b.land) || (tapsForMana(a) && tapsForMana(b)),
    drawback: true,
    arrives: (has, lacks) => aboutIncoming(has, `enters tapped, unlike ${lacks.label}.`, lacks),
    leaves: (has, lacks) => aboutIncoming(lacks, `doesn't enter tapped, unlike ${has.label}.`, has),
    about: (has) => `${has.label} enters tapped.`,
  }),
];

// Plain facts, when the table has nothing to say

const TYPE_WORDS = ['artifact', 'enchantment', 'creature', 'land', 'planeswalker', 'battle', 'instant', 'sorcery'];

const typeWords = (card: Reading): string => {
  const front = (card.frontType.split('—')[0] ?? '').toLowerCase();
  return TYPE_WORDS.filter((word) => front.includes(word)).join(' ');
};
const plural = (words: string): string => (words.endsWith('y') ? `${words.slice(0, -1)}ies` : `${words}s`);

const bodyOf = ({ card }: Reading): string | null =>
  card.power !== null && card.toughness !== null ? `${card.power}/${card.toughness}` : null;

function facts(outgoing: Reading, incoming: Reading): Sentence[] {
  const found: [key: string, text: string][] = [];
  const out = typeWords(outgoing);
  const into = typeWords(incoming);
  // "Both are lands" is all there would be to say about two lands, and says nothing.
  if (out !== '' && into !== '' && !(outgoing.land && incoming.land && out === into)) {
    const text = out === into ? `Both are ${plural(into)}.` : `It's ${article(into)}; ${outgoing.label} is ${article(out)}.`;
    found.push(['type', text]);
  }
  if (!outgoing.land && !incoming.land) {
    const [was, is] = [outgoing.card.manaValue, incoming.card.manaValue];
    found.push(['mana-value', was === is ? `Both have mana value ${is}.` : `It has mana value ${is}; ${outgoing.label} has ${was}.`]);
  }
  const was = bodyOf(outgoing);
  const is = bodyOf(incoming);
  if (is !== null) {
    if (was === null) found.push(['body', `It comes with ${article(is)} body.`]);
    else if (was === is) found.push(['body', `Both have ${article(is)} body.`]);
    else found.push(['body', `It has ${article(is)} body; ${outgoing.label} has ${was}.`]);
  } else if (was !== null) {
    found.push(['body', `${outgoing.label} has ${article(was)} body.`]);
  }
  return found.map(([key, text]) => ({ key, text, kind: 'fact', evidence: 'verified' }));
}

/** Everything that can be said about putting `incoming` in place of `outgoing`, the most important first. */
export function compareSentences(outgoing: SentenceCard, incoming: SentenceCard): Sentence[] {
  const short = shortName(outgoing.name) !== shortName(incoming.name);
  const out = read(outgoing, short ? shortName(outgoing.name) : outgoing.name);
  const into = read(incoming, short ? shortName(incoming.name) : incoming.name);
  const sentences = RULES.flatMap((rule) => rule(out, into));
  return sentences.length > 0 ? sentences : facts(out, into);
}

/** The first few to show, in order. Disadvantages take their places first: none is dropped to fit an advantage. */
export function shownSentences(all: readonly Sentence[]): Sentence[] {
  const losses = all.filter((s) => s.kind === 'lose');
  const rest = all.filter((s) => s.kind !== 'lose');
  const chosen = new Set([...losses, ...rest].slice(0, MAX_SENTENCES_SHOWN));
  return all.filter((s) => chosen.has(s));
}
