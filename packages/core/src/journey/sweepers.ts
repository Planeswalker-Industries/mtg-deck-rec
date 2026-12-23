/**
 * What a card with Tagger's sweeper tag does to the board, read from its rules text: Wail of the Nim's one damage is not
 * Wrath of God. Only tagged cards are ever given here, and there are no card names: what the text doesn't prove is
 * "unclear". For display only: ranking reads none of this.
 */
import { withoutReminders } from './rules-text';

export type SweeperMechanism = 'destroy' | 'exile' | 'sacrifice' | 'damage' | 'toughness' | 'bounce' | 'library';
/** Whose creatures; "noncreature" for one that takes something other than creatures. */
export type SweeperScope = 'all' | 'opponents' | 'one player' | 'noncreature';
/** What a sweep picks by, so that some creatures (or permanents) stay. */
export type SweeperRestriction =
  'mana value' | 'power' | 'toughness' | 'colour' | 'type' | 'tapped' | 'attacking' | 'flying' | 'counters' | 'chosen' | 'other';
/** The one word a player would file it under. "broad": it can take every creature, everyone's or every opponent's. */
export type SweeperKind = 'broad' | 'selective' | 'damage' | 'bounce' | 'unclear';

export interface SweeperMagnitude {
  /** A fixed number, or "variable" for X and "damage equal to …". */
  amount: number | 'variable';
  /** The card can deal less than `amount` too (kicker, tiers). */
  upTo: boolean;
}

export interface Sweeper {
  kind: SweeperKind;
  mechanisms: readonly SweeperMechanism[];
  scope: SweeperScope | null;
  /** For damage and -X/-X only; null otherwise, or when the text gives no number to read. */
  magnitude: SweeperMagnitude | null;
  /** Shrinks rather than damages: "both" is -N/-N, "toughness" takes toughness alone. Null for damage. */
  shrinks: 'both' | 'toughness' | null;
  restrictions: readonly SweeperRestriction[];
  /** The effect is one of several modes, or an alternative such as overload or kicker. */
  optional: boolean;
  /** What a mode picks creatures by, on a card with modes. */
  modePicks: readonly SweeperRestriction[];
  evidence: 'confirmed' | 'unclear';
}

export interface SweeperInput {
  typeLine: string;
  keywords: readonly string[];
  /** `sentenceText`; null when it isn't loaded or is missing, which proves nothing. */
  text: string | null;
}

export const UNCLEAR_SWEEPER: Sweeper = {
  kind: 'unclear',
  mechanisms: [],
  scope: null,
  magnitude: null,
  shrinks: null,
  restrictions: [],
  optional: false,
  modePicks: [],
  evidence: 'unclear',
};

interface Effect {
  mechanism: SweeperMechanism;
  scope: SweeperScope;
  creatures: boolean;
  restrictions: SweeperRestriction[];
  amount: number | 'variable' | null;
  /** -X/-0 and the like: only toughness goes. */
  lopsided?: boolean;
  optional: boolean;
  /** One of a card's listed modes. */
  mode: boolean;
  /** False behind a coin, a vote or a price an opponent can pay, or where the cards come back. */
  sure: boolean;
}

const NUMBER_WORDS: Readonly<Record<string, number>> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const amountOf = (word: string | undefined): number | 'variable' => {
  const lower = (word ?? '').toLowerCase();
  if (/^\d+$/.test(lower)) return Number(lower);
  return NUMBER_WORDS[lower] ?? 'variable';
};

// The object of "destroy all …": whose it is, and what stays

/** Controller phrases, the narrowest first: "target opponent controls" is one player, not every opponent. */
const CONTROLLERS: readonly [SweeperScope | 'own', RegExp][] = [
  [
    'one player',
    /\b(?:(?:target|that|defending|enchanted) (?:player|opponent)(?: or that planeswalker's controller)?(?:'s)? controls?|that opponent controls)\b/i,
  ],
  ['opponents', /\b(?:you don't control|your opponents control|each opponent controls|opponents control)\b/i],
  ['own', /\byou (?:both )?(?:control|own)\b/i],
];

/** The words that end an object: what comes after is another instruction. */
const OBJECT_END =
  /,? (?:then\b|and (?:then )?(?:you|it|tap|put|create|draw|gain|lose|destroy|exile|return|sacrifice|deals?|each (?:opponent|player))\b)|,? where\b|\bequal to\b|\bthe number of\b|\bfrom the battlefield\b|\b(?:and |from )?(?:all )?graveyards?\b|\bto (?:their|its) owners?'?s? hands?\b|\binstead\b|\buntil\b|\bat the beginning\b/i;

const LIST_NOUNS =
  /^(?:,? ?(?:and\/or |and |or )?(?:all |each )?(?:other )?(?:nonland |noncreature )?(?:artifacts?|creatures?|enchantments?|planeswalkers?|lands?|vehicles|spacecraft|battles|permanents attached to creatures)\b,?)+/i;

/** Words after the noun that leave no creature behind but the card itself. */
const ALLOWED_AFTER = /\b(?:other than this \w+|of their choice|they control|on the battlefield|and spacecraft)\b/g;

/** "except for …": what stays. */
const EXCEPT = /,? except (?!those that share)(?:for )?([^.]*)/i;
/** Left out without sparing a creature: cards that aren't creatures, and the card itself. */
const NO_CREATURE_LEFT = /^(?:lands?|planeswalkers?|this \w+)$/i;

const AFTER_NOUN: readonly [SweeperRestriction, RegExp][] = [
  ['type', /\bthat (?:aren't|isn't)(?: an?)? [A-Z]/],
  ['type', /\bthat aren't legendary\b|\bthat's not historic\b/i],
  ['chosen', /\bchosen (?:this way|creature)\b/i],
  ['mana value', /\bmana value\b/i],
  ['power', /\bpower\b/i],
  ['toughness', /\btoughness\b/i],
  ['flying', /\b(?:with|without) (?:flying|horsemanship|shadow)\b/i],
  ['counters', /\bcounters?\b/i],
  ['other', /\bother than\b/i],
  ['colour', /\bcolors?\b/i],
  ['type', /\b(?:of (?:the chosen|that|the creature) type|creature type)\b/i],
  ['attacking', /\b(?:blocked|blocking|attacking)\b/i],
];
const QUALIFIER = /\b(?:with|without|that|of|whose|equal|dealt|named|for each)\b/i;

const BEFORE_NOUN: readonly [SweeperRestriction, RegExp][] = [
  ['colour', /^(?:non)?(?:white|blue|black|red|green)$|^(?:multicolou?red|monocolou?red|colorless)$/i],
  ['tapped', /^(?:un)?tapped$/i],
  ['attacking', /^(?:attacking|blocking|blocked)$/i],
];
/** Words before "creatures" that narrow nothing: the other nouns of a list, and leaving out what isn't a creature. */
const PLAIN_BEFORE =
  /^(?:other|all|each|the|and|or|and\/or|all,|nonland|noncreature|artifacts?|enchantments?|lands?|planeswalkers?|battles?|vehicles|permanents?|creatures?|spacecraft)$/i;
/** "artifact creatures" is a kind of creature; "artifacts, creatures" and "artifact and creature" are a list. */
const KIND_OF_CREATURE = /\b(?:artifact|enchantment|land|token|snow)\s+$/i;

const NONCREATURE =
  /\b(?:artifacts?|enchantments?|lands?|planeswalkers?|battles?|tokens|Auras|Equipment|Vehicles|Plains|Islands?|Swamps?|Mountains?|Forests?)\b/i;

interface Target {
  scope: SweeperScope;
  creatures: boolean;
  restrictions: SweeperRestriction[];
  own: boolean;
}

/** `object` follows "all" or "each"; `subject` is whom the sentence has said before it, for "they control" and sacrifices. */
function targetOf(object: string, subject: string): Target | null {
  let scope: SweeperScope = 'all';
  let rest = object.split(OBJECT_END)[0] ?? '';
  // "except for creatures you control with flying" says what stays, not whose creatures go.
  const except = EXCEPT.exec(rest);
  if (except) rest = rest.slice(0, except.index);
  // Sparing your own still takes every opponent's.
  const spared = !except || /\byou control\b/i.test(except[1]!) ? [] : except[1]!.split(/,? and |, /);
  const narrowing = spared.filter((item) => !NO_CREATURE_LEFT.test(item.trim()));
  let own = false;
  const controller = CONTROLLERS.find(([, pattern]) => pattern.test(rest));
  if (controller) {
    if (controller[0] === 'own') own = true;
    else scope = controller[0];
    rest = rest.replace(controller[1], '');
  } else {
    if (/\b(?:target|that) (?:player|opponent)\b/i.test(subject)) scope = 'one player';
    else if (/\b(?:each|target) opponent\b/i.test(subject)) scope = 'opponents';
  }
  rest = rest.replace(/ {2,}/g, ' ').trim();
  // Cards in a hand or a graveyard, counters and life are not the board.
  if (rest === '' || /^(?:(?!(?:with|without|that|of|creatures|permanents)\b)[\w'-]+,? )*?cards?\b|^(?:[\w'-]+ )?counters?\b/i.test(rest))
    return null;

  const noun = /(?<!non)(?<!non-)\bcreatures?\b|\bpermanents?\b/i.exec(rest);
  // "Destroy all Humans": a creature type named on its own.
  const subtype = noun === null && !NONCREATURE.test(rest) && /^(?:other )?[A-Z]/.test(rest);
  const creatures = subtype || (noun !== null && !/\bnoncreature\b/i.test(rest) && !/^permanents? with that name/i.test(rest));
  const restrictions = new Set<SweeperRestriction>(subtype ? ['type'] : []);
  for (const item of narrowing) restrictions.add(/\bcommanders?\b/i.test(item) ? 'other' : 'type');
  if (noun) {
    // A list's other nouns are not words about this one.
    const before = rest.slice(0, noun.index);
    if (KIND_OF_CREATURE.test(before)) restrictions.add('type');
    for (const word of before.split(/[\s,]+/)) {
      if (word === '') continue;
      const named = BEFORE_NOUN.find(([, pattern]) => pattern.test(word));
      if (named) restrictions.add(named[0]);
      else if (/^nontoken$/i.test(word)) restrictions.add('other');
      else if (!PLAIN_BEFORE.test(word)) restrictions.add('type');
    }
    const after = rest.slice(noun.index + noun[0].length).trim();
    if (/^tokens?\b/i.test(after)) restrictions.add('type');
    const qualifier = after.replace(LIST_NOUNS, '').replace(ALLOWED_AFTER, '').trim();
    const matched = AFTER_NOUN.filter(([, pattern]) => pattern.test(qualifier));
    for (const [restriction] of matched) restrictions.add(restriction);
    if (matched.length === 0 && QUALIFIER.test(qualifier)) restrictions.add('other');
    // Only the pile someone picks.
    if (/\bin (?:the|that|their) (?:chosen )?piles?\b/i.test(after)) restrictions.add('chosen');
  }
  return { scope: creatures ? scope : 'noncreature', creatures, restrictions: [...restrictions], own };
}

// The effects in one sentence

const DESTROYS = /\b(destroy|exile|airbend)s?\b(?: this \w+,| [^.,;]*? and)?? (?:all|each(?! of\b)) ([^.;:•]*)/gi;
const SACRIFICES = /\bsacrifices? (?:all|each(?! of\b)) ([^.;:•]*)/gi;
const RETURNS = /\breturns? (?:all|each) ([^.;:•]*?) to (?:their|its) (?:owners?'?s? )?hands?\b([^.;:•]*)/gi;
const RETURNS_TO_HAND_FIRST = /\breturns? to (?:their|its) owners?'?s? hands? (?:all|each) ([^.;:•]*)/gi;
const TO_LIBRARY =
  /\b(?:puts?|shuffles?) (?:[^.]*?, and )?(?:all|each) ([^.;:•]*?) (?:on (?:the )?(?:top|bottom) of|into) (?:their|its) (?:owners?'?s? )?librar/gi;
const DAMAGE =
  /(?:\b(that much|twice X|X plus \d+|\d+|X) (?:additional )?)?\bdamage (equal to [^.]*? |divided [^.]*?)?(?:to|among) ([^.]*?)(?=\.|$|;| and (?:an additional )?(?:\d+|X) (?:additional )?damage)/gi;
const DAMAGE_TO_SELF = /\beach (tapped |untapped )?creature deals damage to itself\b/i;
const SHRINKS = /([^.;:•]*?\bcreatures?\b[^.;:•]*?) gets? (?:twice |an additional )?([+-](?:\d+|X))\/-(\d+|X)/gi;
/** Where the creatures that get -X/-X are named; "this creature" and "target creature" are one. */
const SUBJECT =
  /\b(?:(?:all|each) (?:other )?(?:(?!creature)[\w-]+ ){0,2}creatures?|(?:(?:other|non-?[\w-]+,?|white|blue|black|red|green|artifact|enchantment|snow|legendary|attacking|blocking|tapped|untapped|token) )*(?:creatures|creature tokens))\b/gi;
const COUNTERS = /\bputs? (a|one|two|three|four|five|six|x|\d+) -1\/-1 counters? on each ([^.;]*)/gi;
const CHOSEN_ONES = /\b(?:destroys?|exiles?) (?:any number of target|up to (?:one|two|three|x) target|(?:two|three|x) target)\b([^.]*)/i;
const THE_REST = /\b(destroys?|exiles?|sacrifices?) (?:the rest\b|all but\b)/i;
const HALF = /\bsacrifices? half\b/i;
/** The caster keeps up to so many, so may keep none; a player who "chooses" for themself keeps them. */
const MAY_KEEP_NONE = /(?:^|[.:—•] )choose up to \w+ creatures?\b/i;
/** One is kept before "all other …" go; where a planeswalker may be picked instead, no creature need be. */
const ONE_PICKED = /\bchoose a (?:creature\b(?! or)|nonland permanent\b)/i;

/** The sweep may not happen: someone can pay to stop it, or chance or a vote decides. */
const IN_DOUBT = /\bunless\b|\bif no one does\b|\bis exactly\b/i;
const CHANCE = /\bflips? a coin\b|\bcoin comes up\b|\bvotes?\b|\bvillainous choice\b/i;
/** Cards come back, so the board isn't cleared for good. */
const COMES_BACK =
  /\breturns? (?:those cards|the exiled cards|them|that card)\b[^.]*\bto the battlefield\b|\breturns one of the exiled cards\b/i;
const REPLACED = /\bputs? (?:(?:all )?[^.]*?\b(?:exiled|revealed)\b[^.]*?|that card )onto the battlefield\b/i;

interface Context {
  /** The whole text, for what another sentence says about this one. */
  text: string;
  line: string;
  optional: boolean;
  mode: boolean;
}

function effectsIn(sentence: string, { text, line, optional, mode }: Context): Effect[] {
  const found: Effect[] = [];
  const sure = !IN_DOUBT.test(sentence) && !CHANCE.test(line);
  const add = (mechanism: SweeperMechanism, target: Target | null, more: Partial<Effect> = {}) => {
    // A sweep of your own side alone is no removal.
    if (!target || target.own) return;
    const { scope, creatures, restrictions } = target;
    found.push({ mechanism, scope, creatures, restrictions, amount: null, optional, mode, sure, ...more });
  };
  // Only "they control" and a sacrifice leave it to the sentence's subject to say whose cards go.
  const target = (object: string, index: number, sacrificed = false) => {
    if (!sacrificed && !/\bthey control\b/i.test(object)) return targetOf(object, '');
    // "Then they shuffle …": whoever "they" are was named earlier in the line.
    const earlier = /\bthey (?:shuffle|sacrifice)\b/i.test(sentence) ? line.slice(0, line.indexOf(sentence)) : '';
    return targetOf(object, earlier + sentence.slice(0, index));
  };

  for (const m of sentence.matchAll(DESTROYS)) {
    const mechanism = m[1]!.toLowerCase() === 'destroy' ? 'destroy' : 'exile';
    const taken = target(m[2]!, m.index);
    if (taken?.creatures && /^other\b/i.test(m[2]!) && ONE_PICKED.test(line)) taken.restrictions.push('chosen');
    add(mechanism, taken, mechanism === 'exile' && COMES_BACK.test(text) ? { sure: false } : {});
  }
  for (const m of sentence.matchAll(SACRIFICES)) {
    add('sacrifice', target(m[1]!, m.index, true), REPLACED.test(text) ? { sure: false } : {});
  }
  for (const m of sentence.matchAll(RETURNS)) add('bounce', target(`${m[1]} ${m[2]}`, m.index));
  for (const m of sentence.matchAll(RETURNS_TO_HAND_FIRST)) add('bounce', target(m[1]!, m.index));
  for (const m of sentence.matchAll(TO_LIBRARY)) add('library', target(m[1]!, m.index), REPLACED.test(text) ? { sure: false } : {});

  for (const m of sentence.matchAll(DAMAGE)) {
    const object = m[3]!;
    // The nearest "each": "each opponent and each creature they control".
    const creatures = /\b(?:each|all) (?:(?!(?:each|all)\b)[\w'/-]+ ){0,4}?creatures?\b/i.exec(object);
    const amount = m[2] ? 'variable' : m[1] ? amountOf(m[1]) : 'variable';
    if (creatures) {
      const phrase = object.slice(creatures.index).replace(/^(?:each|all) /i, '');
      // "each creature they control" means whoever the object named before it.
      add('damage', targetOf(phrase, object.slice(0, creatures.index)), { amount });
    } else if (/\b(?:each|all) (?:[\w'-]+ ){0,2}?planeswalkers?\b/i.test(object)) {
      add('damage', { scope: 'noncreature', creatures: false, restrictions: [], own: false }, { amount });
    }
  }
  const self = DAMAGE_TO_SELF.exec(sentence);
  if (self) {
    add('damage', { scope: 'all', creatures: true, restrictions: self[1] ? ['tapped'] : [], own: false }, { amount: 'variable' });
  }

  for (const m of sentence.matchAll(SHRINKS)) {
    // The subject starts at the last "creatures" before "gets": "When this enters, creatures your opponents control get …".
    const start = [...m[1]!.matchAll(SUBJECT)].at(-1)?.index;
    if (start === undefined) continue;
    const subject = m[1]!.slice(start);
    const forEach = /^[^.]*\bfor each\b/i.test(sentence.slice(m.index + m[0].length));
    const phrase = subject.replace(/^(?:all |each )/i, '');
    // "those creatures get -2/-2 instead": whose they are was said earlier in the line.
    const earlier = /\bthose $/i.test(m[1]!.slice(0, start)) ? line.slice(0, line.indexOf(sentence)) : '';
    const lopsided = m[2]!.toLowerCase() !== `-${m[3]!.toLowerCase()}`;
    add('toughness', targetOf(phrase, earlier), { amount: forEach ? 'variable' : amountOf(m[3]), lopsided });
  }
  for (const m of sentence.matchAll(COUNTERS)) add('toughness', target(m[2]!, m.index), { amount: amountOf(m[1]) });

  const chosen = CHOSEN_ONES.exec(sentence);
  if (chosen) {
    const creatures = /\bcreatures?\b/i.test(chosen[1]!);
    add(/exile/i.test(chosen[0]) ? 'exile' : 'destroy', {
      scope: creatures ? 'all' : 'noncreature',
      creatures,
      restrictions: ['chosen'],
      own: false,
    });
  }
  const rest = THE_REST.exec(sentence);
  if (rest && /\bcreatures?\b|\bpermanents?\b/i.test(line)) {
    const mechanism = /^sacrific/i.test(rest[1]!) ? 'sacrifice' : /^exile/i.test(rest[1]!) ? 'exile' : 'destroy';
    const scope = /\beach opponent\b|\beach opponent's\b/i.test(line)
      ? 'opponents'
      : /\btarget (?:player|opponent)\b/i.test(line)
        ? 'one player'
        : 'all';
    // Keeping as many as whoever has the fewest, or a number someone names, may leave everything.
    const counted = /\ba number of\b|\bthat many\b/i.test(line);
    const restrictions: SweeperRestriction[] = MAY_KEEP_NONE.test(line) ? [] : ['chosen'];
    add(mechanism, { scope, creatures: true, restrictions, own: false }, counted ? { sure: false } : {});
  }
  if (HALF.test(sentence)) add('sacrifice', { scope: 'all', creatures: true, restrictions: ['chosen'], own: false });
  return found;
}

// The whole card

const MODE_LINE = /^(?:•|\+ \{)/;
const LOYALTY_LINE = /^[+−-]?(?:\d+|X):/;
/** A sentence about a price paid or a condition met, which the card works without. */
const ALTERNATIVE =
  /\bif (?:this spell|it) was kicked\b|\bif [^,]*\bcost was paid\b|\bif the gift was promised\b|\bif you do\b|\bif X is\b|\binstead\b|\bwhen you cycle\b|\bthreshold\b/i;

/** A legendary creature excepted from its own sweep goes by its name; a word in "s" may be a kind ("other than Angels"). */
const EXCEPT_ITSELF = /\b(except for|other than) (?:[A-Z][\w'-]* )*[A-Z][\w'-]*[^s\W](?=[.,]| gets?\b)/g;

function allEffects({ typeLine, keywords, text: raw }: SweeperInput): Effect[] {
  if (raw === null) return [];
  const plain = withoutReminders(raw).replace(/"/g, '');
  const text = /\bLegendary\b.*\bCreature\b/.test(typeLine) ? plain.replace(EXCEPT_ITSELF, '$1 this creature') : plain;
  const planeswalker = /\bPlaneswalker\b/.test(typeLine);
  const overload = keywords.includes('Overload') || /^overload\b/im.test(text);
  return text.split('\n').flatMap((line) => {
    const mode = MODE_LINE.test(line);
    const loyalty = planeswalker && LOYALTY_LINE.test(line);
    return line.split(/(?<=\.)\s+/).flatMap((sentence) => {
      const optional = mode || loyalty || ALTERNATIVE.test(sentence);
      const context = { text, line, optional, mode };
      const found = effectsIn(sentence, context);
      const alternative = { ...context, optional: true };
      // With overload, "target" reads "each"; with cleave, the words in square brackets go.
      if (overload && /\btarget\b/i.test(sentence)) found.push(...effectsIn(sentence.replace(/\btarget\b/gi, 'each'), alternative));
      if (keywords.includes('Cleave') && sentence.includes('[')) {
        found.push(...effectsIn(sentence.replace(/ ?\[[^\]]*\]/g, ''), alternative));
      }
      return found;
    });
  });
}

/** The strongest effect names the card: a sweep of every creature outranks damage, then bounce, then a part. */
const RANK: Readonly<Record<SweeperKind, number>> = { broad: 4, damage: 3, bounce: 2, selective: 1, unclear: 0 };

function kindOf(effect: Effect): SweeperKind {
  if (!effect.sure) return 'unclear';
  if (!effect.creatures || effect.restrictions.length > 0) return 'selective';
  if (effect.mechanism === 'damage' || effect.mechanism === 'toughness') return 'damage';
  if (effect.mechanism === 'bounce') return 'bounce';
  return effect.scope === 'one player' ? 'selective' : 'broad';
}

function magnitudeOf(effects: readonly Effect[]): SweeperMagnitude | null {
  const amounts = effects.map((e) => e.amount).filter((a) => a !== null);
  if (amounts.length === 0) return null;
  const fixed = amounts.filter((a) => a !== 'variable');
  if (fixed.length < amounts.length) return { amount: 'variable', upTo: false };
  const most = Math.max(...fixed);
  return { amount: most, upTo: fixed.some((a) => a !== most) };
}

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

const HALF_BELOW = /^• (?:Destroy|Exile) all creatures with (mana value|power|toughness) (\d+) or less\.$/m;
const HALF_ABOVE = /^• (?:Destroy|Exile) all creatures with (mana value|power|toughness) (\d+) or greater\.$/m;
/** More than one mode may be picked, so two halves can both happen. */
const PICKS_BOTH = /\bchoose (?:two|three|four|one or more|one or both|any number)\b|^entwine\b/im;

/** A mode for one kind of creature: "Destroy all Dragon creatures.", "… damage to each non-outlaw creature." */
const KIND_MODE = /^(?:•|\+ \{).*?\b(?:(?:destroy|exile) all|damage to each) (non-?)?([\w-]+) creatures?\.$/gim;

/** Two modes that are one word and its opposite ("Dragon", "non-Dragon"), as printed; null without such a pair. */
export function opposedModes(text: string | null): { kind: string; rest: string } | null {
  const modes = [...withoutReminders(text ?? '').matchAll(KIND_MODE)];
  for (const [, , word] of modes.filter((mode) => !mode[1])) {
    const other = modes.find((mode) => mode[1] && mode[2]!.toLowerCase() === word!.toLowerCase());
    if (other) return { kind: word!, rest: `${other[1]}${other[2]}` };
  }
  return null;
}

/**
 * Two modes that split every creature between them ("3 or less" and "4 or greater", "legendary" and "nonlegendary"):
 * taken together they clear the board.
 */
function halvesClearTheBoard(text: string | null): boolean {
  const [below, above] = [HALF_BELOW.exec(text ?? ''), HALF_ABOVE.exec(text ?? '')];
  const numbers = below !== null && above !== null && below[1] === above[1] && Number(above[2]) <= Number(below[2]) + 1;
  return (numbers || opposedModes(text) !== null) && PICKS_BOTH.test(text ?? '');
}

/** What a sweeper-tagged card does. Never call it for a card without the tag. */
export function classifySweeper(input: SweeperInput): Sweeper {
  const read = allEffects(input);
  // The halves' own effects stay beside the whole, which keeps what each mode picks by.
  const half = halvesClearTheBoard(input.text) ? read.find((e) => e.mode && e.creatures) : undefined;
  const effects: Effect[] = half ? [...read, { ...half, scope: 'all', restrictions: [], optional: true }] : read;
  const kind = effects.map(kindOf).reduce<SweeperKind>((best, k) => (RANK[k] > RANK[best] ? k : best), 'unclear');
  // A part that is sure says little beside creatures that may or may not all go.
  if (kind === 'unclear' || (kind === 'selective' && effects.some((e) => !e.sure && e.creatures))) return UNCLEAR_SWEEPER;
  const best = effects.filter((e) => kindOf(e) === kind);
  const pickers = effects.filter((e) => e.mode && e.creatures).flatMap((e) => e.restrictions);
  const scopes = unique(best.map((e) => e.scope));
  return {
    kind,
    mechanisms: unique(effects.filter((e) => e.sure).map((e) => e.mechanism)),
    // The widest of them: "all" is what a player would call a card that can do either.
    scope: (['all', 'opponents', 'one player', 'noncreature'] as const).find((s) => scopes.includes(s)) ?? null,
    magnitude: magnitudeOf(best),
    shrinks: !best.every((e) => e.mechanism === 'toughness') ? null : best.some((e) => e.lopsided) ? 'toughness' : 'both',
    restrictions: kind === 'selective' ? unique(best.flatMap((e) => e.restrictions)) : [],
    optional: best.every((e) => e.optional),
    modePicks: unique(pickers),
    evidence: 'confirmed',
  };
}

/** "13 damage", "X damage", "up to 3 damage", "-4/-4", "-2 toughness"; null when the text gives no number to say. */
export function sweeperAmount({ magnitude, shrinks }: Pick<Sweeper, 'magnitude' | 'shrinks'>): string | null {
  if (!magnitude) return null;
  const n = magnitude.amount === 'variable' ? 'X' : magnitude.amount;
  const amount = shrinks === 'both' ? `-${n}/-${n}` : shrinks ? `-${n} toughness` : `${n} damage`;
  return magnitude.upTo ? `up to ${amount}` : amount;
}
