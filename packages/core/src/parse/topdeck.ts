import { z } from 'zod';
import { parseDecklist } from './decklist';

/**
 * TopDeck.gg tournament search results (POST https://topdeck.gg/api/v2/tournaments, T113) reduced to what the corpus
 * keeps: each tournament's date, size and shape, and per entry its standing, record and decklist. Player names and
 * ids are never requested, so they are not read here either.
 *
 * A standing row's decklist is text ("~~Commanders~~" then the main deck) and, where TopDeck has one, a structured
 * `deckObj` ({ Commanders: { name: { count } }, Mainboard: { … } }). An entry whose decklist is a link to another site
 * or missing has no deck: other sites' lists are never fetched.
 */

const count = z.number().int().min(0);

const standingSchema = z.looseObject({
  wins: count.optional(),
  draws: count.optional(),
  losses: count.optional(),
  decklist: z.string().nullish(),
  deckObj: z.unknown().optional(),
});

const tournamentSchema = z.looseObject({
  TID: z.string().min(1),
  format: z.string(),
  startDate: z.number().int().positive(),
  swissNum: count.nullish(),
  topCut: count.nullish(),
  standings: z.array(standingSchema).nullish(),
});

export interface TopdeckEntry {
  /** 1 for the winner, in the order TopDeck lists the standings. */
  standing: number;
  wins: number;
  draws: number;
  losses: number;
  decklist: string | null;
  deckObj: unknown;
}

export interface TopdeckTournament {
  tid: string;
  format: string;
  startedAt: Date;
  swissRounds: number | null;
  topCut: number | null;
  entries: TopdeckEntry[];
}

const SECONDS_TO_MS = 1000;

/**
 * The tournaments in a search response, or null when the response isn't a list of them. A tournament that doesn't
 * match the documented shape is dropped and counted, so one odd event can't stop a run.
 */
export function topdeckTournaments(json: unknown): { tournaments: TopdeckTournament[]; malformed: number } | null {
  if (!Array.isArray(json)) return null;
  const tournaments: TopdeckTournament[] = [];
  let malformed = 0;
  for (const item of json) {
    const parsed = tournamentSchema.safeParse(item);
    if (!parsed.success) {
      malformed++;
      continue;
    }
    const t = parsed.data;
    tournaments.push({
      tid: t.TID,
      format: t.format,
      startedAt: new Date(t.startDate * SECONDS_TO_MS),
      swissRounds: t.swissNum ?? null,
      topCut: t.topCut ?? null,
      entries: (t.standings ?? []).map((s, i) => ({
        standing: i + 1,
        wins: s.wins ?? 0,
        draws: s.draws ?? 0,
        losses: s.losses ?? 0,
        decklist: s.decklist ?? null,
        deckObj: s.deckObj,
      })),
    });
  }
  return { tournaments, malformed };
}

export interface TopdeckCardLine {
  name: string;
  quantity: number;
}

export interface TopdeckDeck {
  commanders: TopdeckCardLine[];
  /** The rest of the deck, basics included. */
  cards: TopdeckCardLine[];
}

/** "~~Commanders~~", TopDeck's section header. */
const TOPDECK_HEADER = /^\s*~~\s*(.+?)\s*~~\s*$/gm;
/**
 * TopDeck sends lists with their line breaks and quotes escaped (a backslash and an "n" between lines, checked
 * 2026-12-02): a list with no real line break is unescaped first.
 */
const ESCAPED_NEWLINE = /(?:\\r)?\\n/g;
const ESCAPED_QUOTE = /\\(['"\\])/g;
const unescapeList = (text: string) => (text.includes('\n') ? text : text.replace(ESCAPED_NEWLINE, '\n').replace(ESCAPED_QUOTE, '$1'));
/** A decklist that is only a link to another site's list. */
const LINK_ONLY = /^\s*https?:\/\/\S+\s*$/;

/** deckObj's sections: the command zone and the main deck. Anything else (a sideboard, a maybeboard) is not the 100. */
const DECK_OBJ_SECTIONS = { commanders: 'Commanders', cards: 'Mainboard' } as const;

function deckObjSection(value: unknown): TopdeckCardLine[] | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const lines: TopdeckCardLine[] = [];
  for (const [name, card] of Object.entries(value)) {
    const quantity = typeof card === 'number' ? card : (card as { count?: unknown } | null)?.count;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || name.trim() === '') return null;
    lines.push({ name: name.trim(), quantity });
  }
  return lines;
}

function fromDeckObj(deckObj: unknown): TopdeckDeck | null {
  if (deckObj === null || typeof deckObj !== 'object') return null;
  const sections = deckObj as Record<string, unknown>;
  const commanders = deckObjSection(sections[DECK_OBJ_SECTIONS.commanders]);
  const cards = deckObjSection(sections[DECK_OBJ_SECTIONS.cards]);
  if (!commanders || !cards || commanders.length === 0) return null;
  return { commanders, cards };
}

function fromText(text: string): TopdeckDeck | null {
  if (LINK_ONLY.test(text)) return null;
  const { lines, usedHeaders } = parseDecklist(unescapeList(text).replace(TOPDECK_HEADER, '$1'));
  // Without its headers, parseDecklist would guess the commander from the first card; a guess is not a tournament list.
  if (!usedHeaders) return null;
  const pick = (section: string) => lines.filter((l) => l.section === section).map((l) => ({ name: l.name, quantity: l.quantity }));
  const commanders = pick('commander');
  if (commanders.length === 0) return null;
  return { commanders, cards: pick('main') };
}

/** An entry's deck: from deckObj where it has one that reads, else from the text. Null when there is no list here. */
export function topdeckDeck(entry: Pick<TopdeckEntry, 'decklist' | 'deckObj'>): TopdeckDeck | null {
  return fromDeckObj(entry.deckObj) ?? (entry.decklist ? fromText(entry.decklist) : null);
}
