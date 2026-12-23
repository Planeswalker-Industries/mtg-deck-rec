import type { Finish } from '../contract';

/** One card read from another site's deck page. Sideboard, maybeboard and token cards are never listed. */
export interface LinkedCard {
  name: string;
  quantity: number;
  board: 'commander' | 'companion' | 'main';
  /** The printing the deck's owner chose, where the site says. Both or neither. */
  setCode?: string;
  collectorNumber?: string;
  finish?: Finish;
}

export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The parsed JSON, or null for text that isn't any: a site whose page changed is an answer, not an exception. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Set codes and collector numbers `parseDecklist` reads back; anything else would end up in the card's name. */
const SET_CODE = /^[A-Za-z0-9]{2,6}$/;
const COLLECTOR_NUMBER = /^[A-Za-z0-9★†Φ-]+$/;
const FINISH_MARK: Partial<Record<Finish, string>> = { foil: ' *F*', etched: ' *E*' };

function cardLine({ name, quantity, setCode, collectorNumber, finish }: LinkedCard): string {
  const printing = setCode && collectorNumber && SET_CODE.test(setCode) && COLLECTOR_NUMBER.test(collectorNumber);
  return `${quantity} ${name}${printing ? ` (${setCode.toUpperCase()}) ${collectorNumber}` : ''}${(finish && FINISH_MARK[finish]) ?? ''}`;
}

/**
 * Decklist text for a deck read from a link, so it goes through the same parser and name resolution as a pasted one.
 * With no commander marked, the Commander section stays empty, which makes the app ask for one. Null when a card has no
 * name or quantity, or the deck has no cards: the page isn't what we expect, and part of a deck is worse than none.
 */
export function linkedDecklist(cards: readonly LinkedCard[]): string | null {
  const clean = cards.map((card) => ({ ...card, name: card.name.replace(/\s+/g, ' ').trim() }));
  if (clean.some(({ name, quantity }) => name === '' || !Number.isInteger(quantity) || quantity < 1)) return null;
  const board = (which: LinkedCard['board']) => clean.filter((card) => card.board === which).map(cardLine);
  const companion = board('companion');
  const main = board('main');
  if (main.length === 0) return null;
  return [
    'Commander',
    ...board('commander'),
    '',
    ...(companion.length > 0 ? ['Companion', ...companion, ''] : []),
    'Deck',
    ...main,
    '',
  ].join('\n');
}

/** Copies of cards in the deck itself, commanders included: the number sites print beside "Main Deck". */
export const mainDeckSize = (cards: readonly LinkedCard[]) =>
  cards.reduce((sum, card) => (card.board === 'companion' ? sum : sum + card.quantity), 0);

const NAMED_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const MAX_CODE_POINT = 0x10ffff;

/** Text from HTML with its entities decoded: "Akroma&#39;s Will". */
export function htmlText(html: string): string {
  return html.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (entity, hex?: string, decimal?: string, name?: string) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code <= MAX_CODE_POINT ? String.fromCodePoint(code) : entity;
  });
}

/*
 * Pages come from other people, up to megabytes of them, and a pattern that looks for the end of a tag from every place
 * one starts takes minutes on a page of unclosed tags. So the page readers find their way with these, which pass over
 * the text once; a pattern only ever reads one short piece, from its start.
 */

/** The text before and after the first `mark`, or null when it isn't there. */
export function cut(text: string, mark: string): [before: string, after: string] | null {
  const at = text.indexOf(mark);
  return at < 0 ? null : [text.slice(0, at), text.slice(at + mark.length)];
}

/** What follows each `mark`, up to the next one. */
export const piecesAfter = (text: string, mark: string): string[] => text.split(mark).slice(1);

/** What is inside the first `<tag …>` whose attributes pass `matches`, up to its first closing tag. */
export function elementBody(html: string, tag: string, matches: (attributes: string) => boolean): string | null {
  const open = `<${tag}`;
  for (let start = html.indexOf(open); start >= 0;) {
    const end = html.indexOf('>', start);
    if (end < 0) return null;
    if (matches(html.slice(start + open.length, end))) return cut(html.slice(end + 1), `</${tag}>`)?.[0] ?? null;
    start = html.indexOf(open, end);
  }
  return null;
}
