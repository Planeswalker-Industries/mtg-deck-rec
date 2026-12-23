import type { CardSummary, DeckSection, Finish, LineFlag, ParsedLine, ResolvedLine } from '../contract';
import { isOrdinaryHeading } from './headings';
import { normalizeName } from './normalize';

const SECTION_ALIASES: ReadonlyMap<string, DeckSection> = new Map([
  ['commander', 'commander'],
  ['commanders', 'commander'],
  ['command zone', 'commander'],
  ['deck', 'main'],
  ['main', 'main'],
  ['main deck', 'main'],
  ['mainboard', 'main'],
  ['library', 'main'],
  ['sideboard', 'sideboard'],
  ['side', 'sideboard'],
  ['maybeboard', 'maybeboard'],
  ['maybe', 'maybeboard'],
  ['considering', 'maybeboard'],
  ['companion', 'companion'],
  ['companions', 'companion'],
]);

/** Where a line belongs. Tokens are never cards of a deck or a collection, so they get no `DeckSection`. */
type Placement = DeckSection | 'tokens';

/** "Tokens", and Archidekt's own "Tokens & Extras". */
const TOKENS = /^tokens?(?:\s*(?:&|and)\s*extras)?$/i;

/**
 * A pasted line can be 20,000 characters long, so every pattern below must read it in one pass: no two parts of one compete
 * for the same characters, and none tries a run of spaces from each of its spaces. `readRow` makes each run one space, but
 * marks taken out leave runs behind.
 */

/** "// Commander", "Commander:", "Deck (99)", "# Sideboard" */
const HEADER = /^(?:\/\/|#)?\s*([a-z][a-z& ]*?)\s*(?:\(\d+\))?\s*:?\s*$/i;

/** "[Sideboard]" alone on its line: a header in brackets, not a category after a card. */
const BRACKETED_HEADER = /^\[([^\]]+)\]$/;

/** "Creatures (12)" or "Ramp:". No card name ends that way, so with no quantity in front it can only be a heading. */
const HEADING_SHAPE = /(?:\((\d+)\)\s*:?|:)$/;

/** Arena's export opens with "About" and "Name <deck name>". */
const ARENA_ABOUT = /^about$/i;
const ARENA_NAME = /^name\b/i;

/** "- 1 Sol Ring", "• Sol Ring" */
const BULLET = /^[-*•]\s+/;
const SIDEBOARD_PREFIX = /^SB:\s*/i;
/** "Commander: Chulane, Teller of Tales" on one line. */
const COMMANDER_PREFIX = /^commanders?\s*:\s+/i;

/** Archidekt "[Ramp,Draw]" / "[Commander{top}]", MTGGoldfish "[CMM]", Deckstats "[CMM#400]". */
const BRACKETS = /\s?\[([^[\]]*)\]/g;
const BRACKET_SET = /^[A-Z0-9]{2,6}$/;
const BRACKET_PRINTING = /^([A-Za-z0-9]{2,6})#([A-Za-z0-9★†Φ-]+)$/;
/** Archidekt's settings on a category: "{top}", "{noDeck}", "{noPrice}". */
const CATEGORY_SETTINGS = /\{[^{}]*\}/g;
const OUTSIDE_DECK = /\{noDeck\}/i;

/** "*F*" foil, "*E*" and TappedOut's "*f-etch*" etched, "*CMDR*" the commander. */
const STAR_MARKS = /\s?\*(F|E|F-ETCH|CMDR)\*/gi;
/** Deckstats marks the commander in a comment: "# !Commander". */
const COMMANDER_COMMENT = /\s#\s*!commander\b/i;
/** Archidekt ^Label^. */
const LABELS = /\s\^[^^]*\^/g;
/** Moxfield #tag / #!tag and Deckstats comments, which run to the end of the line. */
const TAGS = /\s#.*$/;
/** MTGGoldfish "<400>", or a treatment such as "<borderless>". */
const ANGLES = /\s?<([^<>]*)>/g;
const ANGLE_NUMBER = /^(?=.*\d)[A-Za-z0-9★†Φ-]+$/;
/** MTGGoldfish's finish at the end of the line. */
const PAREN_FINISH = /\s+\((F|E|FE)\)$/;
/** TappedOut "(CMM:400)". */
const COLON_PRINTING = /\(([A-Za-z0-9]{2,6}):([A-Za-z0-9★†Φ-]+)\)/;
/** "Sol Ring x1", "Sol Ring x 1" */
const TRAILING_QUANTITY = /\s+[x×]\s*(\d+)(?=\s+\(|$)/i;
const PARENS = /\s?\(([^()]*)\)/g;
/** Words for how a printing looks: "(borderless)", "(Extended Art)", "(foil etched)". No card's name has them in brackets. */
const TREATMENT_WORDS: ReadonlySet<string> = new Set(
  'alt alternate anime art border borderless etched extended foil frame full galaxy halo nonfoil old prerelease promo retro showcase surge textured'.split(
    ' ',
  ),
);

/** "1x Sol Ring (C21) 263" — quantity, name, optional set + collector number. */
const CARD_LINE = /^(?:(\d+)\s*[x×]?\s+)?(.+?)(?:\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([A-Za-z0-9★†Φ-]+))?)?$/i;

/** One line read as a card, before anything around it is considered. */
interface CardText {
  /** Absent when the line names none: a card typed bare, or a heading. */
  quantity?: number;
  name: string;
  setCode?: string;
  collectorNumber?: string;
  finish?: Finish;
  /** Where the line itself says the card belongs, whatever section it is under. */
  placed?: Placement;
  /** `placed` came from an Archidekt category. */
  byCategory?: boolean;
  /** The line names a treatment, which no heading does. */
  treated?: boolean;
}

/** Where a card's Archidekt categories put it. The first is the one it is filed under; Commander counts anywhere. */
function categoryPlacement(content: string): Placement | undefined {
  const categories = content.split(',').map((category) => ({
    name: category.replace(CATEGORY_SETTINGS, '').trim().toLowerCase(),
    outside: OUTSIDE_DECK.test(category),
  }));
  const primary = categories[0];
  const section = primary && SECTION_ALIASES.get(primary.name);
  if (section === 'sideboard' || section === 'maybeboard') return section;
  if (categories.some((c) => SECTION_ALIASES.get(c.name) === 'commander')) return 'commander';
  // A "Tokens" category that counts toward the deck holds the cards that make tokens.
  if (primary?.outside) return TOKENS.test(primary.name) ? 'tokens' : 'maybeboard';
  return section === 'companion' ? section : undefined;
}

function readCard(text: string): CardText | null {
  const marks: Omit<CardText, 'quantity' | 'name'> = {};
  let body = text.replace(BULLET, '');
  if (SIDEBOARD_PREFIX.test(body)) {
    body = body.replace(SIDEBOARD_PREFIX, '');
    marks.placed = 'sideboard';
  } else if (COMMANDER_PREFIX.test(body)) {
    body = body.replace(COMMANDER_PREFIX, '');
    marks.placed = 'commander';
  }

  body = body.replace(BRACKETS, (_, content: string) => {
    const printing = BRACKET_PRINTING.exec(content);
    const placed = categoryPlacement(content);
    if (printing) {
      marks.setCode = printing[1];
      marks.collectorNumber = printing[2];
    } else if (placed) {
      marks.placed = placed;
      marks.byCategory = true;
    } else if (BRACKET_SET.test(content)) marks.setCode = content;
    return ' ';
  });
  body = body.replace(STAR_MARKS, (_, mark: string) => {
    if (mark.toUpperCase() === 'CMDR') marks.placed = 'commander';
    else marks.finish = mark.toUpperCase() === 'F' ? 'foil' : 'etched';
    return ' ';
  });
  if (COMMANDER_COMMENT.test(body)) marks.placed = 'commander';
  body = body.replace(LABELS, ' ').replace(TAGS, '');
  body = body.replace(ANGLES, (_, content: string) => {
    if (ANGLE_NUMBER.test(content)) marks.collectorNumber = content;
    return ' ';
  });
  body = body.replace(/\s+/g, ' ').trim();
  body = body.replace(PAREN_FINISH, (_, finish: string) => {
    marks.finish = finish === 'F' ? 'foil' : 'etched';
    return '';
  });
  body = body.replace(PARENS, (whole, content: string) => {
    const words = content.toLowerCase().split(/[\s,/-]+/);
    if (!words.every((word) => TREATMENT_WORDS.has(word))) return whole;
    marks.treated = true;
    if (words.includes('etched')) marks.finish = 'etched';
    else if (words.includes('foil')) marks.finish = 'foil';
    return '';
  });
  body = body.replace(COLON_PRINTING, '($1) $2').trim();

  let trailing: number | undefined;
  if (!/^\d+\s*[x×]?\s/i.test(body)) {
    body = body.replace(TRAILING_QUANTITY, (_, count: string) => {
      trailing = Number(count);
      return '';
    });
  }

  const match = CARD_LINE.exec(body);
  if (!match?.[2]) return null;
  const quantity = match[1] === undefined ? trailing : Number(match[1]);
  const setCode = match[3] ?? marks.setCode;
  const collectorNumber = match[4] ?? marks.collectorNumber;
  return {
    ...marks,
    name: match[2],
    ...(quantity === undefined ? {} : { quantity }),
    ...(setCode ? { setCode: setCode.toUpperCase() } : {}),
    ...(collectorNumber ? { collectorNumber } : {}),
  };
}

type Row =
  | { kind: 'blank' }
  | { kind: 'skip' }
  | { kind: 'header'; section: Placement }
  | { kind: 'card'; card: CardText; bare: boolean; shaped: boolean; text: string };

function readRow(raw: string): Row {
  const text = raw.replace(/\s+/g, ' ').trim().replace(BRACKETED_HEADER, '$1').trim();
  if (!text) return { kind: 'blank' };
  const title = HEADER.exec(text)?.[1]?.toLowerCase();
  const section = title && (TOKENS.test(title) ? 'tokens' : SECTION_ALIASES.get(title));
  if (section) return { kind: 'header', section };
  if (text.startsWith('//') || text.startsWith('#')) return { kind: 'skip' };
  const card = readCard(text);
  if (!card) return { kind: 'skip' };
  // Nothing but words: a set code, a finish or a mark says the line is a card even without a quantity.
  const shaped = card.quantity === undefined && HEADING_SHAPE.test(text);
  const bare = shaped || (card.quantity === undefined && !card.setCode && !card.finish && !card.placed && !card.treated);
  return { kind: 'card', card, bare, shaped, text };
}

function readRows(rawLines: readonly string[]): Row[] {
  const rows = rawLines.map(readRow);
  const about = rawLines.findIndex((raw, i) => ARENA_ABOUT.test(raw.trim()) && ARENA_NAME.test(rawLines[i + 1]?.trim() ?? ''));
  if (about >= 0) rows.fill({ kind: 'skip' }, about, about + 2);
  return rows;
}

/** Whether a line's own count is that of the copies listed under it: "Gwen's friends (5)" above five. One proves nothing. */
function countsCardsBelow(rows: readonly Row[], index: number, text: string): boolean {
  const count = Number(HEADING_SHAPE.exec(text)?.[1] ?? 0);
  let copies = 0;
  for (let i = index + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row?.kind === 'card' && row.card.quantity !== undefined) copies += row.card.quantity;
    else if (row?.kind === 'card' || row?.kind === 'header' || copies > 0) break;
  }
  return count > 1 && copies === count;
}

/** A pasted line that was left out of the deck as a heading or a token, and may have been meant as a card. */
export type DroppedLine = Pick<ParsedLine, 'lineNo' | 'raw'>;

export interface ParseDecklistResult {
  /**
   * The cards, in the text's order. A line flagged `heading` is probably a heading or a token and not a card; only the
   * catalog can tell ("Ramp" is no card, "Rhystic Study" typed without a quantity is), so `settleHeadings` decides
   * once names are resolved. `ambiguous` beside it marks one that sits where a heading does, at the start of a block
   * with a card line under it: there even a card's exact name ("Burn", "Sacrifice") may be a heading.
   */
  lines: ParsedLine[];
  /** Lines shaped like a heading ("Korvold:") that are neither an ordinary one nor above as many cards as they say. */
  dropped: DroppedLine[];
  /** True when the text used section headers; false for plain lists. */
  usedHeaders: boolean;
  /** True when nothing named a commander and the first card was taken as it. */
  commanderGuessed: boolean;
}

export interface ParseDecklistOptions {
  /**
   * A Commander header with no card under it means the list names none, so the first card is not taken as it: the player
   * is asked. `applyLineFixes` leaves one when the commander's line is skipped, and `linkedDecklist` when a
   * site marks none. Off for the corpus's lists, which have nobody to ask.
   */
  askForCommander?: boolean;
}

/**
 * Parses decklist text from Arena, MTGO, Moxfield, Archidekt, MTGGoldfish, Deckstats, TappedOut and hand-written lists
 * into lines. Name resolution happens later, against the card catalog. The commander is the card under a Commander
 * header, else the one a mark on its own line names, else a short trailing block, else the first main-deck card:
 * headerless exports lead with it.
 */
export function parseDecklist(text: string, { askForCommander = false }: ParseDecklistOptions = {}): ParseDecklistResult {
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const rows = readRows(rawLines);
  const cardRows = rows.flatMap((row) => (row.kind === 'card' ? [row] : []));
  const numbered = cardRows.filter((row) => row.card.quantity !== undefined).length;
  // A list has headings when most of its lines have quantities. In one typed by name alone, or with a number only on
  // the basics, a line without a quantity is simply a card.
  const hasHeadings = numbered > 0 && numbered >= cardRows.length - numbered;
  // Under category headings, "Tokens" may be the player's name for cards that make tokens.
  const byCategories = hasHeadings && cardRows.some((row) => row.bare);
  const lastRow = rows.findLastIndex((row) => row.kind !== 'blank');

  const lines: ParsedLine[] = [];
  const dropped: DroppedLine[] = [];
  let usedHeaders = false;
  let section: Placement = 'main';
  /** The section has a card of its own, or headings of its own ("Sideboard", then "Creatures"). */
  let sectionFilled = false;
  let sectionSubdivided = false;
  /** Blank-line-separated groups, used for the MTGO convention of a trailing commander block. */
  let block = { lines: [] as ParsedLine[], filled: false, headed: false };
  const blocks = [block];
  /** Commanders named by a mark on their line, with the section they are under. */
  const marked = new Map<ParsedLine, DeckSection>();
  const byCategory = new Set<ParsedLine>();

  const enter = (next: Placement) => {
    section = next;
    sectionFilled = false;
    sectionSubdivided = false;
  };

  rows.forEach((row, index) => {
    if (row.kind === 'skip') return;
    if (row.kind === 'blank') {
      if (!block.filled) return;
      block = { lines: [], filled: false, headed: false };
      blocks.push(block);
      // "// Commander" exports (Moxfield) end the commander block with a blank line, not a "Deck" header.
      if (section === 'commander' || section === 'companion' || section === 'tokens') enter('main');
      return;
    }
    if (row.kind === 'header') {
      enter(row.section);
      // A tokens block after a plain list says nothing about where that list's commander is.
      if (row.section !== 'tokens') usedHeaders = true;
      return;
    }

    const { card, shaped } = row;
    const inCommandZone = section === 'commander' || section === 'companion';
    // Not a heading: the last line has nothing under it, and the first line of a command zone is its card.
    let leadsBlock = false;
    const heading = hasHeadings && row.bare && (shaped || (index < lastRow && !(inCommandZone && !sectionFilled)));
    if (heading) {
      const next = rows[index + 1];
      const headsCards = next?.kind === 'card' && next.card.quantity !== undefined;
      const startsBlock = shaped || index === 0 || rows[index - 1]?.kind === 'blank';
      if (section === 'tokens' || (inCommandZone && (shaped || headsCards))) enter('main');
      else if (section === 'sideboard' || section === 'maybeboard') {
        if (!sectionFilled) sectionSubdivided = true;
        // The next category of a list whose sideboard is one category among others.
        else if (startsBlock && !sectionSubdivided) enter('main');
      }
      leadsBlock = startsBlock && headsCards;
      block.headed = true;
      if (shaped) {
        if (!isOrdinaryHeading(row.text) && !countsCardsBelow(rows, index, row.text))
          dropped.push({ lineNo: index + 1, raw: rawLines[index] ?? '' });
        return;
      }
    }

    const quantity = card.quantity ?? 1;
    if (quantity <= 0) return;
    if (!heading) {
      sectionFilled = true;
      block.filled = true;
    }

    const placement = card.placed ?? section;
    const maybeToken = placement === 'tokens' && !card.placed && byCategories;
    if (placement === 'tokens' && !maybeToken) return;

    const flags: LineFlag[] = [];
    let { name } = card;
    if (/^A-\S/.test(name)) {
      name = name.slice(2);
      flags.push('alchemy_mapped');
    }
    if (heading || maybeToken) flags.push('heading');
    if (leadsBlock) flags.push('ambiguous');

    const line: ParsedLine = {
      lineNo: index + 1,
      raw: rawLines[index] ?? '',
      quantity,
      name,
      section: placement === 'tokens' ? 'main' : placement,
      flags,
    };
    if (card.setCode) line.setCode = card.setCode;
    if (card.collectorNumber) line.collectorNumber = card.collectorNumber;
    if (card.finish) line.finish = card.finish;
    if (card.placed === 'commander' && section !== 'commander') marked.set(line, section === 'tokens' ? 'main' : section);
    if (card.byCategory) byCategory.add(line);

    lines.push(line);
    if (!flags.includes('heading')) block.lines.push(line);
  });

  // A Commander header beats marks elsewhere: picking another commander in the app rewrites the list under headers and
  // keeps each line as it was typed, the old commander's mark included.
  if (lines.some((l) => l.section === 'commander' && !marked.has(l))) for (const [line, under] of marked) line.section = under;
  const commanderNamed = () => lines.some((l) => l.section === 'commander');

  // MTGO/plain exports without headers put the commander(s) in a short final block after a blank line.
  const filledBlocks = blocks.filter((b) => b.lines.length > 0);
  const last = filledBlocks.at(-1);
  if (
    !usedHeaders &&
    !commanderNamed() &&
    filledBlocks.length >= 2 &&
    last &&
    !last.headed &&
    last.lines.length <= 2 &&
    last.lines.every((l) => l.quantity === 1 && !byCategory.has(l))
  ) {
    for (const line of last.lines) line.section = 'commander';
  }

  // Still no commander: the first card is it (owner rule, 2026-12-01), unless it has more than one copy (a list led by
  // "5 Island"): no commander does, so the deck asks for one instead (T138).
  let commanderGuessed = false;
  const asked = askForCommander && rows.some((row) => row.kind === 'header' && row.section === 'commander');
  if (!commanderNamed() && !asked) {
    const first = lines.find((l) => l.section === 'main' && !l.flags.includes('heading'));
    if (first && first.quantity === 1) {
      first.section = 'commander';
      commanderGuessed = true;
    }
  }

  return { lines, dropped, usedHeaders, commanderGuessed };
}

/** Shorter words are one letter from a card too often to ask about: the categories "Bounce" and "Tribal" (Pounce, Trial). */
const MIN_SLIP_LENGTH = 7;

/** Whether two names differ by one letter added, missing or changed, or by two neighbours swapped. */
function oneSlipApart(a: string, b: string): boolean {
  const shorter = Math.min(a.length, b.length);
  let start = 0;
  while (start < shorter && a[start] === b[start]) start++;
  let end = 0;
  while (end < shorter - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  return (x.length <= 1 && y.length <= 1) || (x.length === 2 && y.length === 2 && x[0] === y[1] && x[1] === y[0]);
}

/** Whether a line's name is a card's with one slip in it ("Sol Rimg"), which scores as low as a heading does on a short name. */
function isSlipOf(name: string, card: CardSummary): boolean {
  const typed = normalizeName(name);
  const full = normalizeName(card.name);
  return typed.length >= MIN_SLIP_LENGTH && [full, ...full.split(' // ')].some((known) => oneSlipApart(typed, known));
}

/** The commanders whose name a line begins ("Korvold" for "Korvold, Fae-Cursed King"), among the cards a search found for it. */
function commandersCalled(name: string, found: readonly CardSummary[], canLead: (card: CardSummary) => boolean): CardSummary[] {
  const typed = normalizeName(name);
  return found.filter((card) => {
    const full = normalizeName(card.name);
    return canLead(card) && full.startsWith(typed) && /^[ ,]/.test(full.slice(typed.length));
  });
}

/** The flags `parseDecklist` leaves for `settleHeadings`, which no line keeps. */
const PARSER_FLAGS: ReadonlySet<LineFlag> = new Set(['heading', 'ambiguous']);

/**
 * Decides the lines `parseDecklist` flagged `heading`, once names are resolved. A doubtful line is asked about, as an
 * unresolved line with the card it may be, and never added or dropped silently:
 * - exactly a card's name: that card, or a question where a heading would sit (`ambiguous`: "Burn" above its cards);
 * - nearly a card's name ("Counterspells", "Sol Rimg"): a question;
 * - anything else ("Ramp", a token): not a card, so it goes, and is named in `dropped` unless it is an ordinary heading.
 * The list's first card, when it can be a commander, takes the place of a guessed one, and is no question if its name
 * is exact. A first line that only begins a commander's name ("Korvold") is a question too, or the next card would lead
 * unseen; not when the card that leads is the one it names, since the line is then the list's title.
 */
export function settleHeadings(
  resolved: readonly ResolvedLine[],
  commanderGuessed: boolean,
  canLead: (card: CardSummary) => boolean,
): { lines: ResolvedLine[]; dropped: DroppedLine[]; commanderGuessed: boolean } {
  const isFlagged = ({ line }: ResolvedLine) => line.flags.includes('heading');
  if (!resolved.some(isFlagged)) return { lines: [...resolved], dropped: [], commanderGuessed };

  const leader = resolved.find((l) => l.line.section === 'commander');
  /** The commanders the list's first line may be short for, when no other is named. */
  const calledFirst = (l: ResolvedLine): CardSummary[] => {
    if (l !== resolved[0] || l.line.quantity !== 1 || l.resolution.status !== 'unresolved' || (leader && !commanderGuessed)) return [];
    const called = commandersCalled(l.line.name, l.resolution.suggestions, canLead);
    const led = leader?.resolution.status === 'resolved' ? leader.resolution.card.id : undefined;
    return called.some((card) => card.id === led) ? [] : called;
  };
  /** The cards a flagged line may be. None: it is a heading or a token. */
  const cardsOf = (l: ResolvedLine): CardSummary[] => {
    const { line, resolution } = l;
    if (resolution.status === 'resolved') return [resolution.card];
    if (resolution.status === 'ambiguous') return resolution.options;
    return resolution.suggestions.some((card) => isSlipOf(line.name, card)) ? resolution.suggestions : calledFirst(l);
  };
  const kept = resolved.filter((l) => !isFlagged(l) || cardsOf(l).length > 0);
  const dropped = resolved
    .filter((l) => isFlagged(l) && cardsOf(l).length === 0 && !isOrdinaryHeading(l.line.name))
    .map(({ line: { lineNo, raw } }) => ({ lineNo, raw }));
  const inDeck = (l: ResolvedLine) => l.line.section === 'main' || l.line.section === 'commander';
  const first = kept.find(inDeck);
  const firstCard = first && isFlagged(first) && first.line.quantity === 1 ? cardsOf(first)[0] : undefined;
  const leads = firstCard !== undefined && canLead(firstCard) && (commanderGuessed || !kept.some((l) => l.line.section === 'commander'));

  const lines = kept.map((l): ResolvedLine => {
    const section = !leads || !inDeck(l) ? l.line.section : l === first ? 'commander' : 'main';
    if (!isFlagged(l)) return { ...l, line: { ...l.line, section } };
    const exact = l.resolution.status === 'resolved' && l.resolution.via !== 'fuzzy';
    if (exact && (!l.line.flags.includes('ambiguous') || (leads && l === first))) {
      return { ...l, line: { ...l.line, section, flags: l.line.flags.filter((flag) => !PARSER_FLAGS.has(flag)) } };
    }
    return { line: { ...l.line, section, flags: ['unresolved'] }, resolution: { status: 'unresolved', suggestions: cardsOf(l) } };
  });
  return { lines, dropped, commanderGuessed: commanderGuessed || leads };
}
