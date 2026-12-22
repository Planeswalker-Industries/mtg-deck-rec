import type { TagRef } from '../contract/cards';
import { isFrontLand } from '../scoring/add';

/**
 * A few true sentences about what changes when one card replaces another, for Swap and the correction pairs. A fixed
 * table of properties, each read from Tagger tags (by UUID), keywords or the rules text: no model, no card list.
 *
 * Every property is read as one of three states. "yes": the card has it. "no": verified without it, which takes loaded
 * rules text and either a text pattern that covers every way the property is printed or printed proof of the opposite.
 * "unknown": anything else. A missing tag is never "no". "You lose …" and "unlike …" sentences need "yes" on one card
 * and "no" on the other; with "unknown" on the other side the sentence only names the card that has the property.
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
  /** Every face's rules text joined by newlines, '' for a card with none; null when not loaded. */
  text: string | null;
}

export interface Sentence {
  key: string;
  text: string;
  kind: 'gain' | 'lose' | 'fact';
  /** "verified": both cards are known. "attributed": only says what the named card has. */
  evidence: 'verified' | 'attributed';
}

/** Three sentences fit under the two cards on a phone; the rest go behind "Why this suggestion?". */
export const MAX_SENTENCES_SHOWN = 3;

/** A longer "for each …" clause is left out of a cost reduction sentence, which should stay near 70 characters. */
const MAX_CONDITION_CHARS = 40;

/** Tagger tags, by UUID. */
const SWEEPER_TAG = '3fb7e4fd-5304-4120-b7c4-8a89f70ad3f0';
const SPOT_REMOVAL_TAG = 'cc12d27d-1d0e-4849-9551-71caead74d24';
const REPEATABLE_REMOVAL_TAG = 'cd7d50fb-4058-4892-9d2b-b395357fd5c2';
const REPEATABLE_DRAW_TAG = '544b4fd6-abf7-4ae3-846f-d8d1e134054c';

type Presence = 'yes' | 'no' | 'unknown';
type CardType = 'creature' | 'artifact' | 'enchantment' | 'planeswalker' | 'land';

const CARD_TYPES: readonly CardType[] = ['creature', 'artifact', 'enchantment', 'planeswalker', 'land'];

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

/** Reminder text describes rules, not this card: cascade's says "costs less", which is no cost reduction. */
function withoutReminders(text: string): string {
  let out = text;
  let before = '';
  while (before !== out) {
    before = out;
    out = out.replace(/\([^()]*\)/g, '');
  }
  return out.replace(/ +(?=\n|$)/g, '').replace(/ {2,}/g, ' ');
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
  const words = lower.replace(/\bnon[- ]?[a-z]+/g, '');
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
  };
}

const shortName = (name: string): string => (name.split(' // ')[0] ?? name).split(', ')[0] ?? name;
const possessive = (card: Reading): string => (card.label.endsWith('s') ? `${card.label}'` : `${card.label}'s`);

// Board wipes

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
 * enough to leave it unknown: "destroy the rest", "sacrifices them" and "creatures get +1/-1" are all wipes.
 */
const MAY_HIT_MANY =
  /\b(?:all|each|overload|cascade|storm|any number|rest|them|cop(?:y|ies)|creatures|permanents|artifacts|enchantments|planeswalkers|lands|tokens)\b|gets? [+-](?:\d+|X)\/-|gets? -|-1\/-1 counter|\bup to (?:two|three|four|five|six|x)\b|\b(?:target|that) player\b/i;
/**
 * Wording that does remove many at once, needed before a wipe known only by its tag is said to clear the board:
 * Liliana of the Veil is tagged, but what she takes from one player is no wipe.
 */
const MASS_REMOVAL =
  /\b(?:destroy|exile|return|put|shuffle)s? (?:all|each)\b|\b(?:all|each) (?:[\w'-]+ ){0,2}creatures?\b|\b(?:destroy|exile|return)s? (?:any number of|the rest|them)\b|\bsacrifices? (?:all other|the rest)\b|\beach (?:player|opponent) sacrifices\b|\b(?:creatures|tokens)\b[^.]*\bgets? [-+]|^overload\b/im;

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

function isWipe(card: Reading): Presence {
  if (opponentsOnlyWipe(card) !== null || everySideWipe(card)) return 'yes';
  if (tagged(card, SWEEPER_TAG)) return card.text === null || MASS_REMOVAL.test(card.text) ? 'yes' : 'unknown';
  return absentUnless(card, MAY_HIT_MANY);
}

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

const isRemoval = (card: Reading): boolean => card.removals.length > 0 || tagged(card, SWEEPER_TAG) || tagged(card, SPOT_REMOVAL_TAG);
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

/** Naming the other card after three types or more makes the sentence too long for one line. */
const MAX_TYPES_WITH_NAME = 2;

const typeList = (types: readonly CardType[], joiner: 'and' | 'or'): string => {
  const words = types.map((type) => `${type}s`);
  const last = words.pop() ?? '';
  return words.length > 0 ? `${words.join(', ')} ${joiner} ${last}` : last;
};

/** Which card types one removal spell can destroy or exile and the other can't. Both must be removal. */
const targetTypes: Rule = (outgoing, incoming) => {
  const reach = (card: Reading): CardType[] => CARD_TYPES.filter((type) => card.removals.some((r) => r.types.includes(type)));
  const out = reach(outgoing);
  const into = reach(incoming);
  if (out.length === 0 || into.length === 0) return [];
  const only = (has: Reading, types: readonly CardType[], other: readonly CardType[], lacks: Reading) => {
    const extra = types.filter((type) => !other.includes(type));
    const verified = extra.filter((type) => lacks.text !== null && !COULD_REACH[type](withoutExcluded(lacks.text, type)));
    return verified.length > 0 ? { types: verified, verified: true, has, lacks } : { types: extra, verified: false, has, lacks };
  };
  const gained = only(incoming, into, out, outgoing);
  const lost = only(outgoing, out, into, incoming);
  const sentences: Sentence[] = [];
  for (const [side, kind] of [
    [gained, 'gain'],
    [lost, 'lose'],
  ] as const) {
    if (side.types.length === 0) continue;
    const named = side.types.length <= MAX_TYPES_WITH_NAME;
    const text = !side.verified
      ? `${side.has.label} can remove ${typeList(side.types, 'and')}.`
      : kind === 'gain'
        ? `Also removes ${typeList(side.types, 'and')}${named ? `, unlike ${side.lacks.label}` : ''}.`
        : `Can't remove ${typeList(side.types, 'or')}${named ? `, unlike ${side.has.label}` : ''}.`;
    sentences.push({ key: `targets-${kind}`, text, kind, evidence: side.verified ? 'verified' : 'attributed' });
  }
  return sentences;
};

const bothWipes = (a: Reading, b: Reading): boolean => isWipe(a) === 'yes' && isWipe(b) === 'yes';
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
    const text = `Cascades ${times(into)}, not ${times(out)} like ${outgoing.label}.`;
    return [{ key: 'cascade', text, kind: more ? 'gain' : 'lose', evidence: 'verified' }];
  }
  return property({
    key: 'cascade',
    detect: hasCascade,
    arrives: (has) => (cascadeCount(has) > 1 ? `Cascades ${times(cascadeCount(has))} when you cast it.` : 'You gain cascade.'),
    leaves: (has) => `You lose ${possessive(has)} cascade.`,
    about: (has) => (cascadeCount(has) > 1 ? `${has.label} cascades ${times(cascadeCount(has))}.` : `${has.label} has cascade.`),
  })(outgoing, incoming);
};

/** In the design's order of importance, which is the order sentences come out in. */
const RULES: readonly Rule[] = [
  property({
    key: 'one-sided',
    detect: sparesYourSide,
    applies: bothWipes,
    arrives: (has, lacks) =>
      sparedThing(has) === 'creatures' ? `Spares your creatures, unlike ${lacks.label}.` : `Spares your side, unlike ${lacks.label}.`,
    leaves: (has, lacks) => `${lacks.label} hits your ${sparedThing(has)} too, unlike ${has.label}.`,
    about: (has) => `${has.label} only hits your opponents' ${sparedThing(has)}.`,
  }),
  property({
    key: 'wipe',
    detect: isWipe,
    arrives: (_, lacks) =>
      removesOne(lacks) ? `A board wipe, where ${lacks.label} removes one thing at a time.` : 'You gain a board wipe.',
    leaves: (has, lacks) =>
      removesOne(lacks) ? `Removes one thing at a time, where ${has.label} is a board wipe.` : `You lose ${possessive(has)} board wipe.`,
    about: (has) => `${has.label} is a board wipe.`,
  }),
  property({
    key: 'exile',
    detect: exilesPermanents,
    applies: bothRemoval,
    arrives: (_, lacks) => (destroys(lacks) ? `Exiles, where ${lacks.label} destroys.` : `Exiles what it removes, unlike ${lacks.label}.`),
    leaves: (has, lacks) => (destroys(lacks) ? `Destroys, where ${has.label} exiles.` : `You lose ${possessive(has)} exile.`),
    about: (has) => `${has.label} exiles what it removes.`,
  }),
  targetTypes,
  property({
    key: 'instant',
    detect: instantSpeed,
    applies: speedTells,
    arrives: (_, lacks) => `Instant speed, where ${lacks.label} is sorcery speed.`,
    leaves: (has) => `Sorcery speed, where ${has.label} is instant speed.`,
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
      return condition !== null ? `Can cost less ${condition}.` : `Can cost less to cast, unlike ${lacks.label}.`;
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
    gain: (_, outgoing) => `Keeps giving mana, where ${outgoing.label} adds it once.`,
    lose: (_, outgoing) => `Adds mana once, not turn after turn like ${outgoing.label}.`,
  }),
  contrast({
    key: 'card-access',
    better: (card) => says(card, DRAWS) && !lendsCards(card),
    worse: (card) => lendsCards(card) && !says(card, DRAWS),
    gain: (_, outgoing) => `Draws cards you keep; ${possessive(outgoing)} are only on loan.`,
    lose: (_, outgoing) => `Lends cards for a short time; ${outgoing.label} draws them.`,
  }),
  property({
    key: 'recursion',
    detect: bringsBack,
    arrives: (_, lacks) => `Gets cards back from a graveyard, unlike ${lacks.label}.`,
    leaves: (has) => `You lose ${possessive(has)} graveyard recursion.`,
    about: (has) => `${has.label} can bring cards back from a graveyard.`,
  }),
  contrast({
    key: 'protection',
    better: (card) => says(card, PROTECTS_TEAM),
    worse: protectsOne,
    gain: (_, outgoing) => `Protects your whole team; ${outgoing.label} covers one.`,
    lose: (_, outgoing) => `Protects just one, where ${outgoing.label} covers your team.`,
  }),
  property({
    key: 'uncounterable',
    detect: cantBeCountered,
    applies: neitherLand,
    arrives: (_, lacks) => `Can't be countered, unlike ${lacks.label}.`,
    leaves: (has) => `Can be countered, where ${has.label} can't.`,
    about: (has) => `${has.label} can't be countered.`,
  }),
  cascadeRule,
  property({
    key: 'enters-tapped',
    detect: entersTapped,
    // Between other permanents a turn's delay says little.
    applies: (a, b) => (a.land && b.land) || (tapsForMana(a) && tapsForMana(b)),
    drawback: true,
    arrives: (_, lacks) => `Enters tapped, unlike ${lacks.label}.`,
    leaves: (has) => `Doesn't enter tapped, unlike ${has.label}.`,
    about: (has) => `${has.label} enters tapped.`,
  }),
];

// Plain facts, when the table has nothing to say

const TYPE_WORDS = ['artifact', 'enchantment', 'creature', 'land', 'planeswalker', 'battle', 'instant', 'sorcery'];

const typeWords = (card: Reading): string => {
  const front = (card.frontType.split('—')[0] ?? '').toLowerCase();
  return TYPE_WORDS.filter((word) => front.includes(word)).join(' ');
};
const article = (words: string): string => (/^[aei]/.test(words) ? `an ${words}` : `a ${words}`);
const plural = (words: string): string => (words.endsWith('y') ? `${words.slice(0, -1)}ies` : `${words}s`);
const capitalized = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const bodyOf = ({ card }: Reading): string | null =>
  card.power !== null && card.toughness !== null ? `${card.power}/${card.toughness}` : null;

function facts(outgoing: Reading, incoming: Reading): Sentence[] {
  const found: [key: string, text: string][] = [];
  const out = typeWords(outgoing);
  const into = typeWords(incoming);
  // "Both are lands" is all there would be to say about two lands, and says nothing.
  if (out !== '' && into !== '' && !(outgoing.land && incoming.land && out === into)) {
    const text = out === into ? `Both are ${plural(into)}.` : `${capitalized(article(into))}, where ${outgoing.label} is ${article(out)}.`;
    found.push(['type', text]);
  }
  if (!outgoing.land && !incoming.land) {
    const [was, is] = [outgoing.card.manaValue, incoming.card.manaValue];
    found.push(['mana-value', was === is ? `Both have mana value ${is}.` : `Mana value ${is}, where ${outgoing.label} has ${was}.`]);
  }
  const was = bodyOf(outgoing);
  const is = bodyOf(incoming);
  if (is !== null) {
    if (was === null) found.push(['body', `Comes with a ${is} body.`]);
    else found.push(['body', was === is ? `Both have a ${is} body.` : `A ${is} body, where ${outgoing.label} has ${was}.`]);
  } else if (was !== null) {
    found.push(['body', `${outgoing.label} has a ${was} body.`]);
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
