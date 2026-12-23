import { describe, expect, it } from 'vitest';
import type { DeckLinkSource } from '../contract';
import { DECK_SITES, shareLink } from './deck-links';
import { htmlText } from './linked-deck';
import { classifyShareResponse } from './share-response';

/** What the app reads at most of one page (`MAX_BODY_CHARS` in the web app's share-import.ts). */
const PAGE_CHARS = 5_000_000;
/** A pattern that isn't linear takes minutes on these; a slow CI machine still has room. */
const MAX_MS = 1_500;

const fill = (unit: string, start = '', end = '') =>
  start + unit.repeat(Math.ceil((PAGE_CHARS - start.length - end.length) / unit.length)) + end;

/** Pages built to make each reader start over again and again: marks repeated, tags and lists that never end. */
const PAGES: Readonly<Record<DeckLinkSource, readonly [what: string, page: string][]>> = {
  archidekt: [['nested lists', fill('[')]],
  deckstats: [
    ['unclosed script tags', fill('<script ')],
    ['scripts of another kind', fill('<script>')],
    ['the attribute over and over', fill('<script data-page="app" ')],
    ['the script never ends', fill('<script data-page="app">')],
    ['nested lists', fill('[', '<script data-page="app">', '</script>')],
  ],
  mtgtop8: [
    ['blank lines after a comment', fill('\n', '//')],
    ['comments', fill('//\n')],
    ['spaces before the format', fill(' ', '// FORMAT')],
    ['the format over and over', fill('// FORMAT\n')],
    ['digits', fill('1', '// FORMAT : EDH\n')],
    ['spaces before a name cut by a line mark', fill(' ', '// FORMAT : EDH\n1 []', 'a\u2028a')],
    ['an unclosed set', fill(' ', '// FORMAT : EDH\n1 [')],
    ['cards', fill('1 [] Sol Ring\n', '// FORMAT : EDH\n')],
  ],
  deckbox: [
    ['unclosed tables', fill('<table class="set_cards ')],
    ['the class over and over', fill('class="set_cards main" ', '<table ')],
    ['the table never ends', fill('<table class="set_cards main">')],
    ['the title over and over', fill('id="deck_main"')],
    ['digits in the title', fill('1', '<table class="set_cards main"></table><b id="deck_main">', '</b>')],
    ['spaces in the title', fill('1 ', '<table class="set_cards main"></table><b id="deck_main">', '</b>')],
    ['unclosed rows', fill('<tr data-id="', '<b id="deck_main">9 cards</b><table class="set_cards main">', '</table>')],
    ['empty rows', fill('<tr data-id="1">', '<b id="deck_main">9 cards</b><table class="set_cards main">', '</table>')],
    [
      'one row of cells',
      fill('class="card_count', '<b id="deck_main">9 cards</b><table class="set_cards main"><tr data-id="1">', '</table>'),
    ],
  ],
  edhrec: [
    ['pieces that never end', fill('self.__next_f.push([1,')],
    ['pieces that are no text', fill('self.__next_f.push([1,"])</script>')],
    ['a deck that never ends', fill('{', 'self.__next_f.push([1,"\\"decklist\\":', '"])</script>')],
    ['the deck over and over', fill('\\"decklist\\":{', 'self.__next_f.push([1,"', '"])</script>')],
  ],
  aetherhub: [
    ['the tab over and over', fill('id="tab_full_1"')],
    ['a tab with no end to its number', fill('1', 'id="tab_full_')],
    ['spaces in a heading', fill(' ', 'id="tab_full_1"><h5>')],
    ['spaces and digits in a heading', fill(' 1', 'id="tab_full_1"><h5>', '</h5>')],
    ['unclosed headings', fill('<h5>', 'id="tab_full_1">')],
    ['headings with no cards', fill('<h5>Main 0 cards</h5>', 'id="tab_full_1">')],
    ['unclosed cards', fill('class="hover-imglink"', 'id="tab_full_1"><h5>Main 1 cards</h5>')],
    ['links with no end', fill('class="hover-imglink">1<a class="cardLink" ', 'id="tab_full_1"><h5>Main 1 cards</h5>')],
    ['one link with no end', fill('class="cardLink" ', 'id="tab_full_1"><h5>Main 1 cards</h5>class="hover-imglink">1<a ')],
  ],
  scryfall: [
    ['nested lists', fill('[')],
    ['digits for a card', fill('1', '{"object":"deck","entries":{"lands":[{"count":1,"raw_text":"', '"}]}}')],
    ['spaces for a card', fill(' ', '{"object":"deck","entries":{"lands":[{"count":1,"raw_text":"1', 'x"}]}}')],
  ],
};

const elapsed = (run: () => unknown) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

describe('a page built to stall its reader', () => {
  const cases = Object.entries(PAGES).flatMap(([site, pages]) =>
    pages.map(([what, page]) => ({ site: site as DeckLinkSource, what, page })),
  );

  it.each(cases)('$site: $what', ({ site, page }) => {
    expect(elapsed(() => DECK_SITES[site].read(page))).toBeLessThan(MAX_MS);
  });

  it.each([['&'], ['&#1'], ['&a'], ['<'], ['&#39;']])('decoding %s', (unit) => {
    expect(elapsed(() => htmlText(fill(unit)))).toBeLessThan(MAX_MS);
  });

  it.each([['<title>'], ['<title> '], ['/cdn-cgi/challenge-platform/'], ['error code: 10'], ['"cloudflare_error" '], ['cf-']])(
    'sorting a page of %s',
    (unit) => {
      const facts = { status: 403, headers: { get: () => null }, body: fill(unit), expects: 'html' as const };
      expect(elapsed(() => classifyShareResponse(facts))).toBeLessThan(MAX_MS);
    },
  );

  it.each([['/'], ['1'], ['decks/'], ['-a'], ['average-deck/']])('a link of %s', (unit) => {
    for (const site of Object.values(DECK_SITES)) {
      expect(elapsed(() => shareLink(fill(unit, `https://${site.host}/decks/`, 'x!')))).toBeLessThan(MAX_MS);
    }
  });
});
