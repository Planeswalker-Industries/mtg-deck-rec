import { describe, expect, it } from 'vitest';
import { shareLink } from './deck-links';

const SCRYFALL_ID = '01234567-89ab-cdef-0123-456789abcdef';

describe('shareLink', () => {
  it.each([
    ['https://archidekt.com/decks/123456/liesa_angels', 'archidekt', 'https://archidekt.com/api/decks/123456/'],
    ['https://deckstats.net/decks/42-Some-Birds', 'deckstats', 'https://deckstats.net/decks/42-Some-Birds'],
    ['https://www.deckstats.net/decks/7/42-some-birds/en?share_key=x#top', 'deckstats', 'https://deckstats.net/decks/42-some-birds'],
    ['https://deckstats.net/decks/42/', 'deckstats', 'https://deckstats.net/decks/42'],
    ['https://mtgtop8.com/event?e=95584&d=925026&f=EDH', 'mtgtop8', 'https://mtgtop8.com/dec?d=925026&f=deck'],
    ['http://www.mtgtop8.com/dec?d=925026&f=Some_Name', 'mtgtop8', 'https://mtgtop8.com/dec?d=925026&f=deck'],
    ['https://deckbox.org/sets/2945535/?s=n', 'deckbox', 'https://deckbox.org/sets/2945535'],
    [
      'https://edhrec.com/commanders/kykar-winds-fury/average-deck',
      'edhrec',
      'https://edhrec.com/commanders/kykar-winds-fury/average-deck',
    ],
    [
      'https://edhrec.com/commanders/kykar-winds-fury/spirits/budget/average-deck/',
      'edhrec',
      'https://edhrec.com/commanders/kykar-winds-fury/spirits/budget/average-deck',
    ],
    [
      'https://www.edhrec.com/average-decks/kykar-winds-fury/spirits',
      'edhrec',
      'https://edhrec.com/commanders/kykar-winds-fury/spirits/average-deck',
    ],
    ['https://aetherhub.com/Deck/some-birds-219601/Gallery/', 'aetherhub', 'https://aetherhub.com/Deck/some-birds-219601'],
    ['https://aetherhub.com/Deck/Public/219601?buy=true', 'aetherhub', 'https://aetherhub.com/Deck/Public/219601'],
    [
      `https://scryfall.com/@some.player/decks/${SCRYFALL_ID}?as=visual`,
      'scryfall',
      `https://api.scryfall.com/decks/${SCRYFALL_ID}/export/json`,
    ],
  ])('reads the deck in %s', (url, site, requestUrl) => {
    expect(shareLink(`  ${url} `)).toMatchObject({ kind: 'deck', site, requestUrl });
  });

  it('links back to the page a player knows, not the address asked for', () => {
    const sourceUrl = (url: string) => {
      const link = shareLink(url);
      return link?.kind === 'deck' ? link.sourceUrl : null;
    };
    expect(sourceUrl('https://archidekt.com/decks/123456/x')).toBe('https://archidekt.com/decks/123456');
    expect(sourceUrl('https://mtgtop8.com/event?e=95584&d=925026&f=EDH')).toBe('https://mtgtop8.com/event?e=95584&d=925026');
    expect(sourceUrl(`https://scryfall.com/@player/decks/${SCRYFALL_ID}?with=usd`)).toBe(
      `https://scryfall.com/@player/decks/${SCRYFALL_ID}`,
    );
  });

  it('reads the collection we can fetch', () => {
    expect(shareLink('https://archidekt.com/collection/v2/1243304?collectionGame=1')).toEqual({
      kind: 'collection',
      site: 'archidekt',
      collectionId: 1243304,
    });
  });

  it.each([
    ['https://moxfield.com/decks/abc_123', 'moxfield', 'deck'],
    ['https://www.moxfield.com/collection/xyz', 'moxfield', 'collection'],
    ['https://moxfield.com/users/someone', 'moxfield', null],
    ['https://store.tcgplayer.com/collection/view/123', 'tcgplayer', 'collection'],
    ['https://www.mtggoldfish.com/deck/1234567#paper', 'mtggoldfish', 'deck'],
    ['https://tappedout.net/mtg-decks/some-birds/', 'tappedout', 'deck'],
    ['https://manabox.app/decks/abc', 'manabox', 'deck'],
    ['https://manabox.app/binders/abc', 'manabox', 'collection'],
    ['https://www.tcgplayer.com/content/magic-the-gathering/deck/Some-Birds/123', 'tcgplayer', 'deck'],
    ['https://infinite.tcgplayer.com/magic-the-gathering/deck/Some-Birds/123', 'tcgplayer', 'deck'],
    ['https://edhrec.com/deckpreview/abc', 'edhrec', 'deck'],
  ])('never fetches %s', (url, site, what) => {
    expect(shareLink(url)).toEqual({ kind: 'export', site, what });
  });

  it.each([
    ['https://archidekt.com/search/decks', 'archidekt'],
    ['https://mtgtop8.com/event?e=95584&f=EDH', 'mtgtop8'],
    ['https://edhrec.com/commanders/kykar-winds-fury', 'edhrec'],
    ['https://aetherhub.com/Deck/Builder/219601', 'aetherhub'],
    ['https://aetherhub.com/Decks/Commander/', 'aetherhub'],
    ['https://scryfall.com/card/c21/263/sol-ring', 'scryfall'],
    ['https://deckstats.net/decks/search/', 'deckstats'],
  ])('knows the site of %s, and that it is no deck', (url, site) => {
    expect(shareLink(url)).toEqual({ kind: 'other', site });
  });

  it.each([
    ['another site', 'https://example.com/decks/1'],
    ['a look-alike host', 'https://deckstats.net.evil.example/decks/42'],
    ['a host that only ends the same', 'https://notdeckbox.org/sets/1'],
    ['a port', 'https://deckbox.org:8080/sets/1'],
    ['a sign-in in the address', 'https://user:pass@deckbox.org/sets/1'],
    ['another protocol', 'ftp://deckbox.org/sets/1'],
    ['a link followed by a list', 'https://deckbox.org/sets/1\n1 Sol Ring'],
    ['a card', '1 Sol Ring'],
    ['nothing', '  '],
  ])('ignores %s', (_what, text) => {
    expect(shareLink(text)).toBeNull();
  });
});
