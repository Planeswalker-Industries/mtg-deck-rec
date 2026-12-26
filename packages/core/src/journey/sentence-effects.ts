import { SPOT_REMOVAL_TAG_ID, SWEEPER_TAG_ID } from './coverage';
import { article } from './rules-text';
import {
  aboutIncoming,
  contrast,
  possessive,
  property,
  says,
  tagged,
  type Presence,
  type Reading,
  type Rule,
  type Sentence,
} from './sentence-table';

/**
 * The jobs a card does, for the comparison sentences (`sentences.ts`): the ones Tagger's most played tags name, read from
 * the rules text so that a sentence says what the card says. Each job is a wording that proves it (`has`) and the words
 * any card doing it would hold (`any`). With none of those, and without Tagger's tag for the job, the card is verified not
 * to do it. So a tag only ever stops a claim: it never makes one, and a missing one proves nothing.
 */

/** Tagger's tag for each job, by UUID, its narrower tags included (a card comes with the parents of its own). */
const TAG = {
  cardAdvantage: 'a9b682a7-47ed-4d0d-8a2f-30e9d075525f',
  draw: 'b6448c45-ce65-4848-aa98-2151e4e07437',
  impulse: 'c05235dd-282d-4799-95a8-44e8b0bd2d30',
  ramp: '2f3e4ad7-5e60-41b4-bdbc-653f16869cf6',
  landRamp: '8e3bf407-28b7-49ab-83d5-5a9c46b1cd79',
  manaProducer: '5f1260dd-e1dc-435a-a9ff-ce7172b7a5cd',
  tutor: 'c768d2ec-3264-4a90-a98f-bea8467857d3',
  counterspell: '690fc968-48ba-4854-a948-3db6bf19d3a9',
  removal: '444f824c-f910-4530-9dbe-ede7a84cd7f9',
  tokens: 'a9657a5d-e7f8-4000-a795-7a78b5fb8923',
  creatureTokens: 'ce1f9c34-7191-49e5-bdfe-f4eeae2ad0c2',
  multipleBodies: '07808167-c4ef-4a2d-bfe9-fa38a5a9d17b',
  sacrificeOutlet: 'c7bd55a7-1ea0-49da-b25e-0be470fbe8ec',
  copy: '8c0894c6-7275-4ea9-afbb-fe621e588b5b',
  flicker: 'e4f2ccba-e715-40cb-8540-5a5d50a5a7bc',
  theft: '3404c16e-d708-492a-8c0f-27bb388e4cc8',
  controlChange: 'f6cb45db-9890-4bbb-a744-c19da0ecefa6',
  castFromLibrary: 'ddc58216-6854-4aac-96ea-e04653213f0c',
  costIgnorer: 'dd10dded-2973-446e-b078-4240bce90cea',
  anthem: '0454fcef-0118-4f10-b9d7-c071845bfbd4',
  keywordAnthem: '2032b8a1-4dea-4742-9fce-3dd2c6e69604',
  powerBoost: 'e7f7559f-5ddd-4262-90ad-04f2ea2a735b',
  extraCombat: 'b0fb4bcb-d667-4799-9eee-7071c69bcd55',
  extraLands: '81ea08d3-c112-4b29-9e09-83f0278e1e12',
  triggerDoubler: 'e03446e0-821d-41a2-9627-43f14a42ab91',
  costReducer: '1a8e9788-b694-4330-a1a4-1aed6183bd57',
  tax: '2ffad104-2092-410d-9a71-080c57b2e8c5',
  opponentLosesLife: 'c0d4b22b-b12e-44c8-8485-36a7247b660f',
  burnPlayer: '081ebf89-e53b-47ff-88e8-1535068212b0',
  groupSlug: '9c231dce-0511-4d19-9722-e9a5a892c4b6',
  handDisruption: '94eb16fe-34e0-48b4-82f1-a9bde410d058',
  discard: 'fce2f2c1-bb65-45e8-8c0a-dd66093067d7',
  mill: '82b4e653-20f8-44a9-ab46-621f7c49b135',
  graveyardFuel: '50ca3b86-4bbb-405c-baf3-40a87f941e2a',
  hateGraveyard: '486b89e1-bd1c-4cbc-8aaf-5e9249478650',
  protection: '6e2cdc7c-b02c-4b59-a171-f93723721b79',
  protectsCreature: '7d4c079e-5fb5-487c-bb38-769d06ce1e2b',
  plusCounters: 'c1100c9e-08bf-4845-9263-1a5f86b9005f',
  untapper: '524690dc-32c2-4b32-b94a-482585d087cd',
  lifegain: '4caab3cc-1d60-44fb-a26a-cc833bc67c97',
  lifeForCards: 'eeb886e6-782d-4e8c-9c1b-9a12b6ae5f79',
  groupHug: 'a07140be-dadf-4c3b-a68a-3e885028aed1',
  scry: '9c30f011-97e4-457e-ba5c-94238d346cdc',
  libraryManipulation: 'f2486826-9b36-4aba-88bb-c2482e72f9ec',
  unblockable: 'efd1179a-681e-4acc-ada7-c7da4ff758fa',
} as const;

/** Longer lists of keywords don't fit a line; three still do. */
const MAX_KEYWORDS_LISTED = 3;

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const NUMBER = '(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+)';
/** What a sentence of an ability can start with, so "its controller draws" isn't read as "you draw". */
const YOU = '(?:^|[.,:—•] |\\bthen |\\band |\\byou (?:may )?|\\bor |\\bto )';

const numberOf = (word: string): number | null => {
  const lower = word.toLowerCase();
  if (lower === 'a' || lower === 'an') return 1;
  if (/^\d+$/.test(lower)) return Number(lower);
  const index = NUMBER_WORDS.indexOf(lower);
  return index > 0 ? index : null;
};
const inWords = (n: number): string => NUMBER_WORDS[n] ?? String(n);
const listOf = (words: readonly string[]): string =>
  words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? '');

/** The card's own abilities, line by line: a quoted ability belongs to a token or to another permanent. */
const ownLines = (card: Reading): string[] => card.lines.map((line) => line.replace(/"[^"]*"/g, ''));
/** What a line does, without what sets it off: "Whenever you draw a card, …" doesn't draw. */
const TRIGGER = /^(?:[^\n":,]{0,40}— )?(?:when(?:ever)?|if|at the beginning of)\b[^\n]*?, (?=\S)/i;
const REPLACES = /\bif (?:you|a|an|one)\b[^.]*\bwould\b/i;
const outcome = (line: string): string => (REPLACES.test(line) ? '' : line.replace(TRIGGER, ''));
const does = (card: Reading, pattern: RegExp): boolean => ownLines(card).some((line) => pattern.test(outcome(line)));
/** The printed text, reminders and quotes included: silence there is proof that the card doesn't do something. */
const mentions = (card: Reading, pattern: RegExp): boolean => pattern.test(card.card.text ?? '');

/** A trigger, a paid ability or a loyalty ability that costs no loyalty: it works more than once. */
const REPEATS = /^(?:[^\n":]{0,40}— )?(?:whenever\b|at the beginning of (?:your|each)\b|\{[^":]*:|\+(?:\d+|X):|0:)/i;
const SPENDS_ITSELF = /\b(?:sacrifice|exile) (?:this|~)/i;
const repeatsWith = (card: Reading, pattern: RegExp): boolean =>
  card.permanent && ownLines(card).some((line) => REPEATS.test(line) && !SPENDS_ITSELF.test(line) && pattern.test(outcome(line)));

interface Effect {
  key: string;
  has: (card: Reading) => boolean;
  /** Every wording or keyword of the job. */
  any: RegExp;
  /** Tagger's tags for it (`TAG`): a card with one is never said to lack the job. */
  tags: readonly string[];
  /** Follows the card's name: "makes creature tokens". */
  says: (card: Reading) => string;
  /** The incoming card is verified without it. */
  loses: (has: Reading, lacks: Reading) => string;
  applies?: (outgoing: Reading, incoming: Reading) => boolean;
  drawback?: boolean;
  /** Gives way to every other sentence (`Sentence.minor`). */
  minor?: boolean;
}

function effect(e: Effect): Rule {
  const detect = (card: Reading): Presence => {
    if (card.text === null) return 'unknown';
    if (e.has(card)) return 'yes';
    // Tags that haven't loaded might have named the job.
    return mentions(card, e.any) || card.card.tags === null || e.tags.some((id) => tagged(card, id)) ? 'unknown' : 'no';
  };
  const rule = property({
    key: e.key,
    detect,
    ...(e.applies ? { applies: e.applies } : {}),
    ...(e.drawback ? { drawback: true } : {}),
    arrives: (has) => aboutIncoming(has, `${e.says(has)}.`),
    leaves: e.loses,
    about: (has) => `${has.label} ${e.says(has)}.`,
  });
  return e.minor ? (a, b) => rule(a, b).map((sentence) => ({ ...sentence, minor: true })) : rule;
}

/** "You lose Cultivate's land ramp." */
const youLose = (what: string) => (has: Reading) => `You lose ${possessive(has)} ${what}.`;

/** Two amounts or ways of the same job, when both cards' are known and differ. */
function versus<T>(
  key: string,
  read: (card: Reading) => T | null,
  same: (a: T, b: T) => boolean,
  tell: (into: T, out: T, outgoing: Reading) => { rest: string; kind: Sentence['kind'] },
  applies: (outgoing: Reading, incoming: Reading) => boolean = () => true,
): Rule {
  return (outgoing, incoming) => {
    if (!applies(outgoing, incoming)) return [];
    const [out, into] = [read(outgoing), read(incoming)];
    if (out === null || into === null || same(out, into)) return [];
    const { rest, kind } = tell(into, out, outgoing);
    return [{ key, text: aboutIncoming(incoming, `${rest}.`, outgoing), kind, evidence: 'verified' }];
  };
}

const better = (into: number, out: number): Sentence['kind'] => (into > out ? 'gain' : into < out ? 'lose' : 'fact');
const notBothLands = (a: Reading, b: Reading): boolean => !(a.land && b.land);

// When a one-time ability happens

type Moment = 'cast' | 'enters' | 'dies' | 'sacrificed';
const WHEN: Record<Moment, string> = {
  cast: '',
  enters: ' when it enters',
  dies: ' when it dies',
  sacrificed: ' when you sacrifice it',
};

/** The one time a line's ability happens; null for one that repeats, waits for something else or has a condition. */
function momentOf(card: Reading, line: string): Moment | null {
  if (/\b(?:if|unless|instead|for each|equal to|where x|would)\b/i.test(line)) return null;
  if (!card.permanent) return /^(?:•|[^.]*—|when|whenever|at the)/i.test(line) ? null : 'cast';
  if (/^when (?:this \w+|~) enters(?: the battlefield)?,/i.test(line)) return 'enters';
  if (/^when (?:this creature|~) dies,/i.test(line)) return 'dies';
  if (/^[^":]*\bsacrifice (?:this \w+|~)[^":]*:/i.test(line)) return 'sacrificed';
  return null;
}

// Cards

const DRAWS = new RegExp(
  `${YOU}draw (${NUMBER}|x|that many) (?:additional )?cards?\\b|\\btarget player draws (${NUMBER}|x) cards?\\b`,
  'im',
);
const DRAWS_SOMEHOW = new RegExp(
  `${YOU}draw (?:(?:${NUMBER}|x|that many) (?:additional )?cards?|cards equal|a card)\\b|\\btarget player draws\\b`,
  'im',
);
const ANY_DRAW =
  /\bdraws?\b|\bclues?\b|\binvestigate|\bconnive|\bexplores?\b|\bcycling\b|\blearn\b|\bmonarch\b|\binitiative\b|\binto your hand\b/i;

interface Draw {
  cards: number;
  moment: Moment;
}

/** The cards a card draws the one time it does, when its text gives the number and draws nothing else. */
function drawOf(card: Reading): Draw | null {
  const drawing = ownLines(card).filter((line) => /\bdraws?\b/i.test(line));
  const [line] = drawing;
  if (line === undefined || drawing.length > 1 || /\bdiscard/i.test(line) || line.match(/\bdraws?\b/gi)?.length !== 1) return null;
  const match = DRAWS.exec(line);
  const cards = numberOf(match?.[1] ?? match?.[2] ?? '');
  const moment = momentOf(card, line);
  return cards === null || moment === null ? null : { cards, moment };
}

const cardsIn = (n: number): string => (n === 1 ? 'a card' : `${inWords(n)} cards`);

const draw = effect({
  key: 'draw',
  has: (card) => does(card, DRAWS_SOMEHOW),
  any: ANY_DRAW,
  tags: [TAG.draw, TAG.cardAdvantage],
  says: (card) => {
    const drawn = drawOf(card);
    if (drawn) return `draws ${cardsIn(drawn.cards)}${WHEN[drawn.moment]}`;
    return repeatsWith(card, DRAWS_SOMEHOW) ? 'can draw cards more than once' : 'can draw cards';
  },
  loses: youLose('card draw'),
});

const drawAmount = versus(
  'draw-amount',
  drawOf,
  (a, b) => a.cards === b.cards && a.moment === b.moment,
  (into, out, outgoing) => ({
    rest: `draws ${cardsIn(into.cards)}${WHEN[into.moment]}. ${outgoing.label} draws ${inWords(out.cards)}${WHEN[out.moment]}`,
    kind: better(into.cards, out.cards),
  }),
);

/** Draws that come with a discard, beside draws that don't. */
const LOOTS = new RegExp(
  `${YOU}draw [^.]*\\bcards?\\b[^.]*?(?:,| and|\\.) ?(?:then )?discard|\\bdiscard [^.]*\\bcards?\\b[^.]*?(?:,|\\.|:) ?(?:then |if you do, )?draw\\b`,
  'im',
);
const loot = contrast({
  key: 'loot',
  better: (card) => does(card, DRAWS_SOMEHOW) && !mentions(card, /\bdiscard/i),
  worse: (card) => does(card, LOOTS),
  gain: (incoming, outgoing) => aboutIncoming(incoming, `draws without discarding, unlike ${outgoing.label}.`, outgoing),
  lose: (incoming, outgoing) => aboutIncoming(incoming, `makes you discard too, unlike ${outgoing.label}.`, outgoing),
});

// Lands and mana

const LAND_WORDS = '(?:land|forest|island|swamp|mountain|plains)';
const LAND_FETCH = new RegExp(
  `search your library for (?:up to )?(${NUMBER}|x|that many|any number of) ([^.]*?)\\b${LAND_WORDS}\\b[^.]*?\\bonto the battlefield`,
  'i',
);
const ANY_LAND_FETCH =
  /\blands?\b[^\n]*\bonto the battlefield\b|\bonto the battlefield\b[^\n]*\blands?\b|\bsearch[^\n]*(?:forest|island|swamp|mountain|plains)\b|\badditional lands?\b|\bpermanent cards?\b/i;

interface Fetch {
  lands: number | null;
  basic: boolean;
}

function fetchOf(card: Reading): Fetch | null {
  for (const line of ownLines(card)) {
    const match = LAND_FETCH.exec(line);
    if (!match) continue;
    const found = numberOf(match[1] ?? '');
    // "Put one onto the battlefield tapped and the other into your hand."
    const splits = /\bput one\b[^.]*\bonto the battlefield/i.test(line);
    return { lands: splits ? 1 : found, basic: /\bbasic\b/i.test(match[2] ?? '') };
  }
  return null;
}

const landsIn = ({ lands, basic }: Fetch): string => {
  const kind = basic ? 'basic land' : 'land';
  return lands === 1 ? `a ${kind}` : `${lands === null ? '' : `${inWords(lands)} `}${kind}s`;
};
const canRamp = (card: Reading): boolean => !card.land && fetchOf(card) !== null;

const landRamp = effect({
  key: 'land-ramp',
  has: canRamp,
  any: ANY_LAND_FETCH,
  tags: [TAG.landRamp, TAG.ramp],
  applies: notBothLands,
  says: (card) => `puts ${landsIn(fetchOf(card) ?? { lands: null, basic: false })} onto the battlefield`,
  loses: youLose('land ramp'),
});

const landRampAmount = versus(
  'land-ramp-amount',
  (card) => (canRamp(card) ? (fetchOf(card)?.lands ?? null) : null),
  (a, b) => a === b,
  (into, out, outgoing) => ({
    rest: `puts ${into === 1 ? 'a land' : `${inWords(into)} lands`} onto the battlefield. ${outgoing.label} puts ${inWords(out)}`,
    kind: better(into, out),
  }),
);

/** Cultivate's other land. */
const LAND_TO_HAND = new RegExp(`search your library for [^.]*?\\b${LAND_WORDS}\\b[^.]*?\\binto your hand\\b`, 'i');
const landToHand = effect({
  key: 'land-to-hand',
  has: (card) => does(card, LAND_TO_HAND),
  any: /\blands?\b[^\n]*\bhand\b|\bsearch\b|cycling\b|\bpermanent cards?\b/i,
  tags: [TAG.tutor],
  applies: notBothLands,
  says: (card) => `${canRamp(card) ? 'also ' : ''}puts a land into your hand`,
  loses: (has) => `You lose the land ${has.label} puts into your hand.`,
});

type ManaColors = 'any' | 'colorless' | readonly string[];
interface Mana {
  amount: number;
  colors: ManaColors;
}

const COLOR_WORDS: Readonly<Record<string, string>> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
const TAPS_FOR_MANA = /^[^":]*\{T\}[^":]*: add\b/i;
const ANY_MANA = /\badds?\b|\bmana\b|\btreasures?\b|\bpowerstones?\b|\beldrazi (?:spawn|scion)|\bgold token/i;
/** Not a spell with a land on its back, whose mana is the land's. */
const taps = (card: Reading): boolean => card.permanent && (card.land || !card.card.typeLine.includes('Land')) && does(card, TAPS_FOR_MANA);
/** Lotus Petal: every mana ability spends the card itself. */
/** Without tapping: a creature sacrificed, a spell cast. */
const MAKES_MANA =
  /^(?![^":]*\{T\})(?:[^":\n]+: |(?:when(?:ever)?|at the beginning of)\b[^\n]*, (?:you may )?)add (?:\{|one|two|three|x|an amount|that much)/i;
const makesMana = (card: Reading): boolean =>
  card.permanent && !card.card.typeLine.includes('Land') && ownLines(card).some((line) => MAKES_MANA.test(line));
const manaOnce = (card: Reading): boolean => ownLines(card).every((line) => !TAPS_FOR_MANA.test(line) || SPENDS_ITSELF.test(line));

/**
 * What tapping it gives, all its mana abilities taken together. Null as soon as one costs mana, asks for something, limits
 * what the mana is for or counts anything: only plain mana compares.
 */
function manaOf(card: Reading): Mana | null {
  if (!card.permanent) return null;
  let amount = 0;
  let any = false;
  const colors = new Set<string>();
  for (const line of ownLines(card).filter((text) => /\badds?\b/i.test(text))) {
    const match = /^\{T\}(?:, pay \d+ life)?: add ([^.]*)\.(?: ~ deals \d+ damage to you\.| this \w+ deals \d+ damage to you\.)?$/i.exec(
      line.trim(),
    );
    if (!match) return null;
    const what = match[1] ?? '';
    if (/^one mana of any color(?: in your commander's color identity)?$/i.test(what)) {
      any = true;
      amount = Math.max(amount, 1);
      continue;
    }
    if (!/^(?:\{[WUBRGC]\})+(?:(?:,? or |, )(?:\{[WUBRGC]\})+)*$/.test(what)) return null;
    for (const option of what.split(/,? or |, /)) {
      const symbols = [...option.matchAll(/\{(\w)\}/g)].map((symbol) => symbol[1] ?? '');
      amount = Math.max(amount, symbols.length);
      for (const symbol of symbols) if (symbol !== 'C') colors.add(symbol);
    }
  }
  if (amount === 0) return null;
  return { amount, colors: any ? 'any' : colors.size === 0 ? 'colorless' : [...colors].sort() };
}

const tapsForMana = effect({
  key: 'taps-for-mana',
  has: (card) => taps(card) || makesMana(card),
  any: ANY_MANA,
  tags: [TAG.manaProducer, TAG.ramp],
  // A spell's one-time mana has its own sentence (`mana`).
  applies: (a, b) => !a.land && !b.land,
  says: (card) => {
    if (!taps(card)) return 'makes mana';
    if (manaOnce(card)) return 'gives mana once';
    const mana = manaOf(card);
    return mana && mana.amount > 1 ? `taps for ${inWords(mana.amount)} mana` : 'taps for mana';
  },
  loses: youLose('mana'),
});

const manaAmount = versus(
  'mana-amount',
  (card) => manaOf(card)?.amount ?? null,
  (a, b) => a === b,
  (into, out, outgoing) => ({
    rest: `taps for ${inWords(into)} mana. ${outgoing.label} taps for ${inWords(out)}`,
    kind: better(into, out),
  }),
);

const colorsInWords = (colors: ManaColors): string =>
  colors === 'any' ? 'any color' : colors === 'colorless' ? 'colorless' : listOf(colors.map((color) => COLOR_WORDS[color] ?? color));
const colorRank = (colors: ManaColors): number => (colors === 'any' ? 5 : colors === 'colorless' ? 0 : colors.length);

const manaColors = versus(
  'mana-colors',
  (card) => manaOf(card)?.colors ?? null,
  (a, b) => String(a) === String(b),
  (into, out, outgoing) => ({
    rest: `makes ${into === 'any' ? 'mana of any color' : `${colorsInWords(into)} mana`}. ${outgoing.label} makes ${colorsInWords(out)}`,
    kind: better(colorRank(into), colorRank(out)),
  }),
);

// Finding cards

const TUTOR = new RegExp(`search your library for (?:up to )?(${NUMBER}|x|any number of) ([^.]*?)\\bcards?\\b([^.]*)`, 'i');

interface Tutor {
  /** "creature", "artifact or enchantment"; empty for any card at all. */
  kind: string;
  /** Null where the text doesn't say it in the same breath. */
  place: 'battlefield' | 'hand' | 'top' | 'graveyard' | null;
}

function tutorOf(card: Reading): Tutor | null {
  if (!mentions(card, /search your library/i)) return null;
  const searches = ownLines(card).filter((line) => /search your library/i.test(line));
  const line = searches[0];
  const match = line === undefined ? null : TUTOR.exec(line);
  if (!match || line === undefined) return null;
  const kind = (match[2] ?? '').trim();
  if (new RegExp(`\\b${LAND_WORDS}\\b`, 'i').test(kind) || / named /i.test(match[3] ?? '')) return null;
  const single = searches.length === 1;
  const places = [
    /\bonto the battlefield\b/i.test(line) ? 'battlefield' : null,
    /\binto your hand\b/i.test(line) ? 'hand' : null,
    /\bon top\b/i.test(line) ? 'top' : null,
    /\binto your graveyard\b/i.test(line) ? 'graveyard' : null,
  ].filter((place) => place !== null) as NonNullable<Tutor['place']>[];
  // A limit after "card" ("with mana value X or less") makes "any card" untrue.
  const limited = /^\s*(?:with|that|of|from)\b/i.test(match[3] ?? '');
  return { kind: kind === '' && limited ? 'certain' : kind, place: single && places.length === 1 ? (places[0] ?? null) : null };
}

const tutorKind = (kind: string): string => {
  if (kind === '') return 'any card';
  if (kind === 'certain') return 'certain cards';
  return kind.length > 30 ? 'certain cards' : `${article(kind)} card`;
};

const tutor = effect({
  key: 'tutor',
  has: (card) => tutorOf(card) !== null,
  any: /\bsearch(?:es)?\b|\btransmute\b|\btransfigure\b|cycling\b|\bpartner with\b|\binitiative\b/i,
  tags: [TAG.tutor],
  says: (card) => {
    const found = tutorOf(card);
    const what = tutorKind(found?.kind ?? 'certain');
    return found?.place === 'graveyard' ? `puts ${what} from your library into your graveyard` : `finds ${what} in your library`;
  },
  loses: youLose('tutor'),
});

const PLACE_WORDS = {
  battlefield: 'onto the battlefield',
  hand: 'into your hand',
  top: 'on top of your library',
  graveyard: 'into your graveyard',
} as const;
const PLACE_RANK = { battlefield: 3, hand: 2, top: 1, graveyard: 0 } as const;

const tutorPlace = versus(
  'tutor-place',
  (card) => tutorOf(card)?.place ?? null,
  (a, b) => a === b,
  (into, out, outgoing) => ({
    rest: `puts what it finds ${PLACE_WORDS[into]}. ${outgoing.label} puts it ${PLACE_WORDS[out]}`,
    kind: better(PLACE_RANK[into], PLACE_RANK[out]),
  }),
);

const tutorReach = versus(
  'tutor-reach',
  (card) => tutorOf(card)?.kind ?? null,
  (a, b) => a === b || tutorKind(a) === tutorKind(b),
  (into, out, outgoing) => ({
    rest: `finds ${tutorKind(into)}. ${outgoing.label} finds ${tutorKind(out)}`,
    kind: into === '' ? 'gain' : out === '' ? 'lose' : 'fact',
  }),
);

// Interaction

const COUNTERS = /\bcounter (?:up to \w+ )?target ([^.\n]*)/i;
const ANY_COUNTER = /\bcounters? (?:target|that|it|all|the|up to|each|those|them)\b|\bcountered\b/i;
const ONLY_SPELLS = /^(?:(?:non)?(?:creature|artifact|enchantment|planeswalker|instant|sorcery)(?:,? or |, )?)+ spell$/i;

interface Counterspell {
  /** "spell" for any; else the words of what it can hit. Null when they are too particular to compare. */
  target: string | null;
  /** The mana that stops it, "enough" when it varies; null when nothing does. */
  toll: string | null;
}

function counterOf(card: Reading): Counterspell | null {
  const line = ownLines(card).find((text) => COUNTERS.test(text));
  const match = line === undefined ? null : COUNTERS.exec(line);
  if (!match) return null;
  const [target = '', payment] = (match[1] ?? '').split(/ unless (?:its|that spell's) controller pays /i);
  const words = target.trim().toLowerCase();
  const plain = words === 'spell' || ONLY_SPELLS.test(words);
  const single = card.text?.match(/\bcounter\b[^.\n]*\btarget\b/gi)?.length === 1;
  const toll = payment === undefined ? null : (/^\{(\d+)\}$/.exec(payment.trim())?.[1] ?? 'enough');
  return { target: plain && single ? words : null, toll };
}

const counterspell = effect({
  key: 'counterspell',
  has: (card) => counterOf(card) !== null,
  any: ANY_COUNTER,
  tags: [TAG.counterspell],
  says: (card) => {
    const target = counterOf(card)?.target ?? null;
    return target === null
      ? 'can counter what others do'
      : `can counter ${target === 'spell' ? 'spells' : target.replace(/ spell$/, ' spells')}`;
  },
  loses: youLose('counterspell'),
});

const counterTarget = versus(
  'counter-target',
  (card) => counterOf(card)?.target ?? null,
  (a, b) => a === b,
  (into, out, outgoing) => {
    const named = (target: string) => (target === 'spell' ? 'any spell' : `only ${target}s`);
    return {
      rest: `counters ${named(into)}. ${outgoing.label} counters ${named(out)}`,
      kind: into === 'spell' ? 'gain' : out === 'spell' ? 'lose' : 'fact',
    };
  },
);

const counterToll: Rule = (outgoing, incoming) => {
  const [out, into] = [counterOf(outgoing), counterOf(incoming)];
  if (!out || !into || (out.toll === null) === (into.toll === null)) return [];
  const toll = into.toll ?? out.toll;
  const rest =
    into.toll !== null ? `can be stopped by paying ${toll}, unlike ${outgoing.label}.` : `can't be paid off, unlike ${outgoing.label}.`;
  return [
    {
      key: 'counter-toll',
      text: aboutIncoming(incoming, rest, outgoing),
      kind: into.toll === null ? 'gain' : 'lose',
      evidence: 'verified',
    },
  ];
};

const BURN =
  /\bdeals (\d+|x) damage (?:divided as you choose )?(?:to|among) (?:up to \w+ )?(?:other )?(any (?:other )?target|target (?:attacking |blocking |tapped |nonblack )?creature(?: or planeswalker| or player)?(?! you control))/i;
const BOUNCE =
  /\breturn (?:up to \w+ )?(?:other )?target ((?:nonland |tapped |attacking )?(?:permanent|creature|artifact|enchantment)s?(?:,? or \w+)?)(?![^.]*\bcards?\b)(?! you (?:control|own))[^.]*?\bto (?:its|their) owners?'s? hands?/i;
const MAY_REMOVE =
  /\bdestroys?\b|\bexiles?\b|\bdamage\b|\bfights?\b|\bsacrifices?\b|[-−](?:\d+|x)\/[-−]|-1\/-1|\bgains? control\b|\breturns? [^.\n]*\bhands?\b|\bshuffles?\b|\bputs? [^.\n]*\b(?:library|graveyard)\b|\bloses all abilities\b|\btarget (?:creature|permanent)\b|\bbase power\b|\bannihilator\b|\bdeathtouch\b/i;

const isRemoval = (card: Reading): boolean => card.removals.length > 0 || tagged(card, SWEEPER_TAG_ID) || tagged(card, SPOT_REMOVAL_TAG_ID);

/** Blinked, not removed: it comes back by itself, not when this card leaves. */
const HANDS_BACK = /\breturn the exiled cards?\b(?![\s\S]*\bleaves the battlefield\b)/i;

const removalWords = (card: Reading): string | null => {
  if (says(card, HANDS_BACK) || says(card, /\bone of the exiled cards\b/i)) return null;
  const types = [...new Set(card.removals.flatMap((removal) => removal.types))];
  if (types.length > MAX_KEYWORDS_LISTED) return 'can remove almost any permanent';
  if (types.length > 0) return `can remove ${listOf(types.map((type) => `${type}s`))}`;
  for (const line of ownLines(card)) {
    const burn = BURN.exec(line);
    if (burn) return `can deal ${burn[1]?.toUpperCase()} damage to ${/^any/i.test(burn[2] ?? '') ? 'any target' : 'a creature'}`;
    const bounce = BOUNCE.exec(line);
    if (bounce) return `can return ${article(bounce[1]!.toLowerCase())} to its owner's hand`;
  }
  return null;
};

/** Beside another removal card, what each can remove tells more (`targets`). */
const removal = effect({
  key: 'removal',
  has: (card) => card.sweeper === null && !tagged(card, SWEEPER_TAG_ID) && removalWords(card) !== null,
  any: MAY_REMOVE,
  tags: [TAG.removal],
  applies: (a, b) => !(isRemoval(a) && isRemoval(b)),
  says: (card) => removalWords(card) ?? 'can remove things',
  loses: youLose('removal'),
});

const graveyardHate = effect({
  key: 'graveyard-hate',
  has: (card) => does(card, /\bexiles? (?:target|all|each|up to)\b(?![^.]*\b(?:your graveyard|onto the battlefield))[^.]*\bgraveyards?\b/i),
  any: /graveyard/i,
  tags: [TAG.hateGraveyard],
  // Beside another removal card it is an extra, which `graveyards` says.
  applies: (a, b) => !(isRemoval(a) && isRemoval(b)),
  says: () => 'can exile cards from graveyards',
  loses: youLose('graveyard hate'),
});

const STEALS =
  /\bgain control of (?:target|all|each|up to)\b[^.]*\b(?:creature|permanent|artifact|enchantment|planeswalker|land)s?\b(?! spell)([^.]*)/i;
const stealing = (card: Reading): string => {
  const line = ownLines(card).find((text) => STEALS.test(text)) ?? '';
  return `can take control of others' cards${/\buntil end of turn\b/i.test(line) ? ' for a turn' : ''}`;
};
const theft = effect({
  key: 'theft',
  has: (card) => does(card, STEALS),
  any: /\bcontrol of\b|\bexchange\b/i,
  tags: [TAG.theft, TAG.controlChange],
  says: stealing,
  loses: (has) => `${has.label} ${stealing(has)}.`,
});

const makesDiscard = effect({
  key: 'makes-discard',
  has: (card) => does(card, /\b(?:target|each) (?:player|opponent)s? (?:[^.]*? and )?discards?\b/i),
  any: /discard/i,
  tags: [TAG.discard, TAG.handDisruption],
  says: () => 'makes others discard',
  loses: (has) => `${has.label} makes others discard.`,
});

// Tokens and sacrifice

const MAKES_CREATURES = new RegExp(`${YOU}create\\b[^.]*?\\bcreature tokens?\\b`, 'i');
const MAKES_TREASURE = new RegExp(`${YOU}create\\b[^.]*?\\btreasure tokens?\\b`, 'i');
const ANY_TOKEN =
  /\bcreates?\b|\btokens?\b|\b(?:amass|fabricate|incubate|populate|afterlife|embalm|eternalize|encore|myriad|squad|offspring|mobilize|living weapon|for mirrodin|job select|investigate)\b/i;
const makes = (card: Reading, pattern: RegExp, what: string): string => `${repeatsWith(card, pattern) ? 'keeps making' : 'makes'} ${what}`;

const creatureTokens = effect({
  key: 'creature-tokens',
  has: (card) => does(card, MAKES_CREATURES),
  any: ANY_TOKEN,
  tags: [TAG.creatureTokens, TAG.tokens, TAG.multipleBodies],
  says: (card) => makes(card, MAKES_CREATURES, 'creature tokens'),
  loses: youLose('creature tokens'),
});

const treasure = effect({
  key: 'treasure',
  has: (card) => does(card, MAKES_TREASURE),
  any: ANY_TOKEN,
  tags: [TAG.tokens],
  says: (card) => makes(card, MAKES_TREASURE, 'Treasure tokens'),
  loses: youLose('Treasure'),
});

/** Every line that makes them does so once: a spell, or an enters or dies trigger. */
const makesOnce = (card: Reading): boolean => {
  const making = ownLines(card).filter((line) => MAKES_CREATURES.test(line));
  return (
    making.length > 0 &&
    making.every((line) => momentOf(card, line) !== null) &&
    !mentions(card, /\b(?:flashback|buyback|storm|replicate)\b/i)
  );
};
const tokensAgain = contrast({
  key: 'tokens-again',
  better: (card) => repeatsWith(card, MAKES_CREATURES),
  worse: makesOnce,
  gain: (incoming, outgoing) => aboutIncoming(incoming, `keeps making creature tokens. ${outgoing.label} makes them once.`, outgoing),
  lose: (incoming, outgoing) => aboutIncoming(incoming, `makes creature tokens once. ${outgoing.label} keeps making them.`, outgoing),
});

const OUTLET = /^(?:[^".:]*, )?sacrifice (?:an?|another|one|two|three|x|any number of) ([^":]*):/i;
const outletOf = (card: Reading): { what: string; free: boolean } | null => {
  if (!card.permanent) return null;
  for (const line of ownLines(card)) {
    const match = OUTLET.exec(line);
    if (!match) continue;
    const kind = /\b(creature|artifact|enchantment|land|permanent|food|treasure|token)s?\b/i.exec(match[1] ?? '')?.[1]?.toLowerCase();
    if (kind === undefined) continue;
    const what = kind === 'food' || kind === 'treasure' ? `${kind[0]!.toUpperCase()}${kind.slice(1)}` : `${kind}s`;
    return { what, free: /^sacrifice /i.test(line) && !(match[1] ?? '').includes(',') };
  }
  return null;
};
const sacOutlet = effect({
  key: 'sac-outlet',
  has: (card) => outletOf(card) !== null,
  any: /\bsacrific/i,
  tags: [TAG.sacrificeOutlet],
  says: (card) => {
    const outlet = outletOf(card);
    return `lets you sacrifice ${outlet?.what ?? 'things'}${outlet?.free ? ' for free' : ''}`;
  },
  loses: youLose('sacrifice outlet'),
});

const SACRIFICE_TO_CAST = /^as an additional cost to cast this spell, sacrifice (an?|two|three) ([\w ]+?)(?:\.| or )/im;
const sacCost = effect({
  key: 'sac-cost',
  has: (card) => says(card, SACRIFICE_TO_CAST) && !says(card, /^as an additional cost to cast this spell, [^.]*\bor\b/im),
  any: /additional cost/i,
  tags: [],
  drawback: true,
  says: (card) => {
    const match = SACRIFICE_TO_CAST.exec(card.text ?? '');
    return `makes you sacrifice ${match?.[1] ?? 'a'} ${match?.[2] ?? 'permanent'} to cast it`;
  },
  loses: (has, lacks) => aboutIncoming(lacks, `asks for no sacrifice, unlike ${has.label}.`, has),
});

// The rest of your board

/** In the order they matter most to a swap. The last three alone are never worth pushing another sentence out. */
const KEYWORDS = [
  'flying',
  'double strike',
  'indestructible',
  'hexproof',
  'shroud',
  'lifelink',
  'deathtouch',
  'trample',
  'haste',
  'menace',
  'infect',
  'ward',
  'intimidate',
  'fear',
  'shadow',
  'skulk',
  'vigilance',
  'first strike',
  'reach',
] as const;
const MINOR_KEYWORDS: ReadonlySet<string> = new Set(['vigilance', 'first strike', 'reach']);
const KEYWORD_LINE = new RegExp(
  `^(?:(?:${KEYWORDS.join('|')}|flash|defender|prowess|protection from [\\w ]+|\\w+walk)(?:[ —]\\{[^,;]*|—[^,;]*)?(?:[,;] |$))+`,
  'i',
);
const keywordsIn = (words: string): string[] => KEYWORDS.filter((keyword) => new RegExp(`\\b${keyword}\\b`, 'i').test(words));

const oneFacedCreature = (card: Reading): boolean => /\bCreature\b/.test(card.frontType) && !card.card.name.includes(' // ');
const ownKeywords = (card: Reading): string[] =>
  keywordsIn(card.lines.filter((line) => KEYWORD_LINE.test(line) && !line.includes('.')).join(', '));

/** Between two creatures: each keyword one is printed with and the other never mentions. */
const keywords: Rule = (outgoing, incoming) => {
  if (![outgoing, incoming].every((card) => card.text !== null && oneFacedCreature(card))) return [];
  const only = (has: Reading, lacks: Reading) =>
    ownKeywords(has)
      .filter(
        (keyword) => !mentions(lacks, new RegExp(`\\b${keyword}\\b`, 'i')) && !lacks.card.keywords.some((k) => k.toLowerCase() === keyword),
      )
      .slice(0, MAX_KEYWORDS_LISTED);
  const tell = (key: string, words: string[], text: string, kind: Sentence['kind']): Sentence[] =>
    words.length === 0
      ? []
      : [{ key, text, kind, evidence: 'verified', ...(words.every((word) => MINOR_KEYWORDS.has(word)) ? { minor: true } : {}) }];
  const lost = only(outgoing, incoming);
  const gained = only(incoming, outgoing);
  return [
    ...tell('keywords-lost', lost, `You lose ${listOf(lost)}.`, 'lose'),
    ...tell('keywords-gained', gained, aboutIncoming(incoming, `has ${listOf(gained)}, unlike ${outgoing.label}.`, outgoing), 'gain'),
  ];
};

const unblockable = effect({
  key: 'unblockable',
  has: (card) => says(card, /^(?:this creature|~) can't be blocked\.?$/im),
  any: /can't be blocked/i,
  tags: [TAG.unblockable],
  applies: (a, b) => oneFacedCreature(a) && oneFacedCreature(b),
  says: () => "can't be blocked",
  loses: (has, lacks) => aboutIncoming(lacks, `can be blocked, unlike ${has.label}.`, has),
});

const TEAM = /(?:^|[.,:—•] |\bthen |\band )((?:other )?)creatures you control ((?:get|have|gain)\b[^.]*)/i;
const PROTECTIVE: ReadonlySet<string> = new Set(['indestructible', 'hexproof', 'shroud', 'ward']);
const bonusIn = (words: string): string[] => {
  const size = /\bgets? (\+(?:\d+|X)\/\+(?:\d+|X))/i.exec(words)?.[1];
  return [...(size ? [size] : []), ...keywordsIn(words)];
};
/** "+1/+1 and haste": what your creatures get. Protection has its own sentence (`team-protection`). */
function teamBonus(card: Reading): string | null {
  for (const line of ownLines(card)) {
    const match = TEAM.exec(line);
    const bonus = match ? bonusIn(match[2] ?? '').filter((word) => !PROTECTIVE.has(word)) : [];
    if (bonus.length === 0) continue;
    return `${listOf(bonus.slice(0, MAX_KEYWORDS_LISTED))}${/\buntil (?:end of turn|your next turn)\b/i.test(line) ? ' for a turn' : ''}`;
  }
  return null;
}
const teamBoost = effect({
  key: 'team-boost',
  has: (card) => teamBonus(card) !== null,
  any: /\bcreatures?\b[^.\n]*\byou control\b|\bcreatures? of the chosen\b|\bother [^.\n]*\bget\b|\bemblem\b/i,
  tags: [TAG.anthem, TAG.keywordAnthem, TAG.powerBoost],
  says: (card) => `gives your creatures ${teamBonus(card)}`,
  loses: (has) => `You lose the ${teamBonus(has)} ${has.label} gives your creatures.`,
});
const teamBoostKind = versus(
  'team-boost-kind',
  teamBonus,
  (a, b) => a === b,
  (into, out, outgoing) => ({ rest: `gives your creatures ${into}. ${outgoing.label} gives them ${out}`, kind: 'fact' }),
);

const HOLDER = /^(?:equipped|enchanted) creature ((?:gets?|has)\b[^.]*)/i;
const holderBonus = (card: Reading): string | null => {
  const words = ownLines(card).flatMap((line) => HOLDER.exec(line)?.[1] ?? []);
  const bonus = bonusIn(words.join(', '));
  return bonus.length > 0 ? listOf(bonus.slice(0, MAX_KEYWORDS_LISTED)) : null;
};
const holderGets = versus(
  'holder-gets',
  holderBonus,
  (a, b) => a === b,
  (into, out, outgoing) => ({ rest: `gives ${into}. ${outgoing.label} gives ${out}`, kind: 'fact' }),
);
const holder = effect({
  key: 'holder',
  has: (card) => holderBonus(card) !== null,
  any: /\b(?:equipped|enchanted) creature\b/i,
  tags: [],
  says: (card) => `gives a creature ${holderBonus(card)}`,
  loses: (has) => `You lose the ${holderBonus(has)} ${has.label} gives a creature.`,
});
const equipCost = versus(
  'equip-cost',
  (card) => {
    const cost = /^equip \{(\d+)\}/im.exec(card.text ?? '')?.[1];
    return cost === undefined ? null : Number(cost);
  },
  (a, b) => a === b,
  (into, out, outgoing) => ({ rest: `costs ${into} to equip. ${outgoing.label} costs ${out}`, kind: better(out, into) }),
);

const COUNTERS_ON =
  /\bputs? [^.]*?\+1\/\+1 counters? on (?:(?:up to \w+ )?(?:another |other )?target|each|another|any|a|an|one|those|that|equipped|enchanted|creatures)\b/i;
const GROWS = /\bputs? [^.]*?\+1\/\+1 counters? on (?:this\b|~|it\b)/i;
const plusCounters = effect({
  key: 'plus-counters',
  has: (card) => does(card, COUNTERS_ON),
  any: /\+1\/\+1 counter|\bproliferate\b/i,
  tags: [TAG.plusCounters],
  says: () => 'puts +1/+1 counters on creatures',
  loses: youLose('+1/+1 counters'),
});
const grows = effect({
  key: 'grows',
  has: (card) => repeatsWith(card, GROWS),
  any: /\bcounters?\b|\bgets \+|\bbecomes?\b/i,
  tags: [],
  applies: (a, b) => oneFacedCreature(a) && oneFacedCreature(b),
  says: () => 'can keep growing',
  loses: (has) => `${has.label} can keep growing.`,
});

const PROTECTS_ONE = /\btarget (?:(?!opponent)[^.])*?\b(?:gains? [^.]*?(?:hexproof|indestructible|shroud|protection from)|phases out)/i;
const protectsOne = effect({
  key: 'protects-one',
  has: (card) => does(card, PROTECTS_ONE) && !mentions(card, /\b(?:creatures|permanents) you control\b|\beach (?:creature|permanent)\b/i),
  any: /\b(?:hexproof|indestructible|shroud|protection|phases?|ward|regenerate|prevent)\b/i,
  tags: [TAG.protection, TAG.protectsCreature],
  says: () => 'can protect one of your cards',
  loses: youLose('protection'),
});

const flicker = effect({
  key: 'flicker',
  has: (card) =>
    does(card, /\bexile (?:up to \w+ )?(?:another |other )?target [^.]*\byou (?:control|own)\b[^\n]*\breturn\b[^.]*\bto the battlefield/i),
  any: /\breturn\b[^\n]*\bbattlefield\b/i,
  tags: [TAG.flicker],
  says: () => 'can blink your own cards to reuse them',
  loses: youLose('blink'),
});

const copies = effect({
  key: 'copies',
  has: (card) => does(card, /\ba copy of (?:target|any|that|another|up to|a|an|equipped)\b|\benters? as a copy of\b|\bcopy target\b/i),
  any: /\bcop(?:y|ies|ied)\b/i,
  tags: [TAG.copy],
  says: (card) => (does(card, /\bcopy (?:target )?[^.]*\b(?:spell|instant|sorcery)\b/i) ? 'can copy a spell' : 'can copy another card'),
  loses: (has) => `${has.label} can make copies.`,
});

const untaps = effect({
  key: 'untaps',
  has: (card) => does(card, /\buntap (?:target|all|each|up to|another|two)\b/i),
  any: /\buntaps?\b/i,
  tags: [TAG.untapper],
  says: () => 'can untap your cards',
  loses: (has) => `${has.label} can untap your cards.`,
});

// Rules of the game it bends

const extraLands = effect({
  key: 'extra-lands',
  has: (card) => does(card, /\byou may play (?:an|one|two|three|up to \w+|any number of) additional lands?\b/i),
  any: /\badditional lands?\b|\bany number of lands\b/i,
  tags: [TAG.extraLands],
  says: () => 'lets you play extra lands',
  loses: youLose('extra land drops'),
});
const extraTurn = effect({
  key: 'extra-turn',
  has: (card) => does(card, /\btakes? (?:an|two) extra turns?\b/i),
  any: /\bextra turn/i,
  tags: [],
  says: () => 'gives you an extra turn',
  loses: youLose('extra turn'),
});
const extraCombat = effect({
  key: 'extra-combat',
  has: (card) => does(card, /\badditional combat phase\b/i),
  any: /\badditional combat\b/i,
  tags: [TAG.extraCombat],
  says: () => 'gives you another combat',
  loses: youLose('extra combat'),
});
const triggersTwice = effect({
  key: 'triggers-twice',
  has: (card) => does(card, /\btriggers an additional time\b/i),
  any: /\badditional time/i,
  tags: [TAG.triggerDoubler],
  says: () => 'makes your abilities trigger again',
  loses: youLose('extra triggers'),
});
const reducesCosts = effect({
  key: 'reduces-costs',
  has: (card) => does(card, /\bspells\b[^.]*\byou cast\b[^.]*\bcosts?\b[^.]*\bless to cast\b/i),
  any: /\bless\b|\bwithout paying\b/i,
  tags: [TAG.costReducer, TAG.costIgnorer],
  says: () => 'makes your spells cost less',
  loses: youLose('cost reduction for your spells'),
});
const taxes = effect({
  key: 'taxes',
  has: (card) =>
    does(card, /\b(?:your opponents cast|noncreature spells|opponents' [^.]*spells?|each spell)\b[^.]*\bcosts? \{?\w+\}? more\b/i),
  any: /\bmore to\b|\bunless\b/i,
  tags: [TAG.tax],
  says: (card) => (does(card, /\bopponents\b/i) ? "makes opponents' spells cost more" : "makes everyone's spells cost more"),
  loses: youLose('tax on spells'),
});
const topOfLibrary = effect({
  key: 'top-of-library',
  has: (card) => does(card, /\byou may (?:play|cast) [^.]*\bfrom the top of your library\b/i),
  any: /\btop of your library\b/i,
  tags: [TAG.castFromLibrary],
  says: () => 'lets you play cards off the top of your library',
  loses: (has) => `${has.label} lets you play cards off the top of your library.`,
});
const freeSpells = effect({
  key: 'free-spells',
  has: (card) =>
    ownLines(card).some(
      (line) =>
        /\byou may cast (?!this spell|~)[^.]*\bwithout paying (?:its|their) mana costs?\b/i.test(line) && !/\bthis spell\b/i.test(line),
    ),
  any: /\bwithout paying\b|\bcascade\b|\bdiscover\b|\{0\}/i,
  tags: [TAG.costIgnorer],
  says: () => 'can cast another card for free',
  loses: (has) => `${has.label} can cast another card for free.`,
});

// Life, graveyards, helping others

const HURTS =
  /\b(?:each|target) (?:opponent|player) loses (?:\d+|x|that much|half)\b|\beach (?:opponent|player)\b[^.]*\bloses (?:\d+|x|that much) life|\bdeals (?:\d+|x|that much|twice that much) damage to (?:each (?:opponent|player)|target (?:player|opponent)|that player)\b/i;
const hurting = (card: Reading): string => `${repeatsWith(card, HURTS) ? 'keeps making' : 'makes'} opponents lose life`;
const hurts = effect({
  key: 'hurts-opponents',
  has: (card) => does(card, HURTS),
  any: /\bloses?\b[^.\n]*\blife\b|\bdamage\b|\blife total\b|\bextort\b|\bafflict\b/i,
  tags: [TAG.opponentLosesLife, TAG.burnPlayer, TAG.groupSlug],
  says: (card) => hurting(card),
  loses: (has) => `${has.label} ${hurting(has)}.`,
});

const helpsOthers = effect({
  key: 'helps-others',
  has: (card) =>
    does(
      card,
      /\beach (?:other )?(?:player|opponent) (?:may )?(?:draws?|creates?|searches|search|gains? (?:\d+|x) life|untaps?)\b|\b(?:target opponent|an opponent) (?:may )?draws?\b/i,
    ),
  any: /\beach (?:other )?(?:player|opponent)|\bopponents?\b|\bplayers?\b|\bcontroller\b/i,
  tags: [TAG.groupHug],
  drawback: true,
  says: () => 'helps the other players too',
  loses: (has, lacks) => aboutIncoming(lacks, `doesn't help the other players, unlike ${has.label}.`, has),
});

const MILLS_YOU = new RegExp(
  `${YOU}mill (?:${NUMBER}|x|that many|half)\\b|\\bputs? the top [^.]*\\bof your library into your graveyard`,
  'i',
);
const millsYou = effect({
  key: 'mills-you',
  has: (card) => does(card, MILLS_YOU),
  any: /\bmills?\b|\binto (?:your|their|its owner's) graveyard|\bdredge\b|\bsurveil\b|\bmanifest dread\b|\bexplores?\b/i,
  tags: [TAG.mill, TAG.graveyardFuel],
  minor: true,
  says: () => 'fills your graveyard',
  loses: (has) => `${has.label} fills your graveyard.`,
});
const millsOthers = effect({
  key: 'mills-others',
  has: (card) => does(card, /\b(?:each|target) (?:player|opponent)s? mills?\b/i),
  any: /\bmills?\b|\binto (?:their|his or her|that player's) graveyard/i,
  tags: [TAG.mill],
  says: () => "mills others' libraries",
  loses: (has) => `${has.label} mills others' libraries.`,
});

const GAINS_LIFE = new RegExp(
  `\\byou (?:[^.]{0,40} and )?gain (\\d+|x|that much|twice that much) life|\\byou gain life equal|${YOU}gain (?:\\d+|x) life`,
  'i',
);
const lifeOf = (card: Reading): number | null => {
  const lines = ownLines(card).filter((line) => GAINS_LIFE.test(line));
  const line = lines[0];
  if (line === undefined || lines.length > 1 || momentOf(card, line) === null) return null;
  const amount = /\bgain (\d+) life/i.exec(line)?.[1];
  return amount === undefined ? null : Number(amount);
};
const gainsLife = effect({
  key: 'gains-life',
  has: (card) => does(card, GAINS_LIFE),
  any: /\bgains?\b[^.\n]*\blife\b|\blifelink\b|\bfoods?\b|\blife total\b|\bextort\b/i,
  tags: [TAG.lifegain],
  minor: true,
  says: (card) => {
    const life = lifeOf(card);
    if (life !== null) return `gains you ${life} life`;
    return repeatsWith(card, GAINS_LIFE) ? 'keeps gaining you life' : 'gains you life';
  },
  loses: (has) => {
    const life = lifeOf(has);
    return life === null ? `You lose ${possessive(has)} life gain.` : `You lose the ${life} life ${has.label} gains you.`;
  },
});

const PAYS_LIFE =
  /\byou (?:[^.]{0,60}\band )?(?:you )?lose (\d+|x|that much|half your) life|\bpay (\d+|x) life|\bdeals (\d+|x) damage to you\b/i;
const lifePaid = (card: Reading): string | null => {
  const line = ownLines(card).find((text) => PAYS_LIFE.test(text));
  const match = line === undefined ? null : PAYS_LIFE.exec(line);
  const amount = match?.[1] ?? match?.[2] ?? match?.[3];
  return amount === undefined ? null : /^\d+$/.test(amount) ? `${amount} life` : 'life';
};
const mayPayLife = (card: Reading): boolean => says(card, /\byou may pay (?:\d+|x) life\b/i);
const costsLife = effect({
  key: 'costs-life',
  has: (card) => lifePaid(card) !== null,
  any: /\bloses?\b[^.\n]*\blife\b|\bhalf (?:your|their) life\b|\bpay\b[^.\n]*\blife\b|\bdamage to you\b|\bP\}|\blife total\b/i,
  tags: [TAG.lifeForCards],
  drawback: true,
  minor: true,
  says: (card) => `${mayPayLife(card) ? 'can cost' : 'costs'} you ${lifePaid(card)}${repeatsWith(card, PAYS_LIFE) ? ' each time' : ''}`,
  loses: (has, lacks) => aboutIncoming(lacks, `costs you no life, unlike ${has.label}.`, has),
});

const DIGS = /\b(?:look at|reveal|exile) the top (\w+) cards of your library\b[\s\S]*?\b(?:put|return)\b[^.]*\b(?:into|to) your hand\b/i;
const digs = effect({
  key: 'digs',
  has: (card) => does(card, DIGS),
  any: /\btop\b|\bmonarch\b|\bventure\b/i,
  tags: [TAG.impulse, TAG.cardAdvantage, TAG.draw],
  says: (card) => {
    const top = numberOf(
      ownLines(card)
        .map((line) => DIGS.exec(line)?.[1] ?? '')
        .find((word) => word !== '') ?? '',
    );
    return `lets you pick from the top ${top === null ? '' : `${inWords(top)} `}cards of your library`;
  },
  loses: youLose('card selection'),
});

const looksAhead = effect({
  key: 'looks-ahead',
  has: (card) => !does(card, DIGS) && does(card, /\b(?:scry|surveil) (?:\d+|x)\b|\blook at the top \w+ cards of your library\b/i),
  any: /\b(?:scry|surveil|fateseal|explores?|clash)\b|\btop\b/i,
  tags: [TAG.scry, TAG.libraryManipulation],
  minor: true,
  says: () => 'helps you set up your next draws',
  loses: (has) => `${has.label} helps you set up your next draws.`,
});
const handSize = effect({
  key: 'hand-size',
  has: (card) => does(card, /\byou have no maximum hand size\b/i),
  any: /\bmaximum hand size\b/i,
  tags: [],
  minor: true,
  says: () => 'removes your hand size limit',
  loses: (has) => `${has.label} removes your hand size limit.`,
});

/** What the card is for: after the removal rules, before how it is cast. */
export const JOB_RULES: readonly Rule[] = [
  removal,
  counterspell,
  counterTarget,
  counterToll,
  drawAmount,
  draw,
  loot,
  digs,
  landRamp,
  landRampAmount,
  landToHand,
  tapsForMana,
  manaAmount,
  manaColors,
  tutor,
  tutorReach,
  tutorPlace,
  extraTurn,
  extraCombat,
  extraLands,
  triggersTwice,
  reducesCosts,
  taxes,
  creatureTokens,
  tokensAgain,
  treasure,
  sacOutlet,
  copies,
  flicker,
  theft,
  topOfLibrary,
  freeSpells,
  teamBoost,
  teamBoostKind,
  holder,
  holderGets,
  equipCost,
  keywords,
  unblockable,
];

/** What else it does, after everything about the job and how it is cast. */
export const SIDE_RULES: readonly Rule[] = [
  sacCost,
  helpsOthers,
  hurts,
  makesDiscard,
  millsOthers,
  graveyardHate,
  protectsOne,
  plusCounters,
  grows,
  untaps,
  costsLife,
  gainsLife,
  millsYou,
  looksAhead,
  handSize,
];
