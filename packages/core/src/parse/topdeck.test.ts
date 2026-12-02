import { describe, expect, it } from 'vitest';
import { topdeckDeck, topdeckTournaments } from './topdeck';

const STARTED_UNIX = 1_764_000_000;

const tournament = (extra: Record<string, unknown> = {}) => ({
  TID: 'abc123',
  tournamentName: 'Some Event',
  format: 'EDH',
  startDate: STARTED_UNIX,
  swissNum: 5,
  topCut: 8,
  standings: [
    { wins: 4, draws: 1, losses: 0, decklist: '~~Commanders~~\n1 Kinnan, Bonder Prodigy\n\n~~Mainboard~~\n1 Sol Ring' },
    { wins: 3, draws: 0, losses: 2, decklist: 'https://www.moxfield.com/decks/xyz' },
    { decklist: null },
  ],
  ...extra,
});

describe('topdeckTournaments', () => {
  it('reads tournaments and numbers the standings in order', () => {
    const parsed = topdeckTournaments([tournament()]);
    expect(parsed?.malformed).toBe(0);
    expect(parsed?.tournaments).toHaveLength(1);
    const t = parsed?.tournaments[0];
    expect(t).toMatchObject({ tid: 'abc123', format: 'EDH', swissRounds: 5, topCut: 8 });
    expect(t?.startedAt.getTime()).toBe(STARTED_UNIX * 1000);
    expect(t?.entries.map((e) => [e.standing, e.wins, e.draws, e.losses])).toEqual([
      [1, 4, 1, 0],
      [2, 3, 0, 2],
      [3, 0, 0, 0],
    ]);
  });

  it('drops and counts a tournament that is not the documented shape', () => {
    const parsed = topdeckTournaments([tournament(), { TID: 'x' }, 'nonsense']);
    expect(parsed?.tournaments).toHaveLength(1);
    expect(parsed?.malformed).toBe(2);
  });

  it('refuses a response that is not a list', () => {
    expect(topdeckTournaments({ error: 'nope' })).toBeNull();
  });

  it('reads a tournament with no standings as empty', () => {
    expect(topdeckTournaments([tournament({ standings: null })])?.tournaments[0]?.entries).toEqual([]);
  });
});

describe('topdeckDeck', () => {
  it('reads the text list by its ~~ headers', () => {
    const deck = topdeckDeck({
      decklist:
        '~~Commanders~~\n1 Tymna the Weaver\n1 Thrasios, Triton Hero\n\n~~Mainboard~~\n1 Sol Ring\n2 Island\n\n~~Sideboard~~\n1 Pact of Negation',
      deckObj: undefined,
    });
    expect(deck).toEqual({
      commanders: [
        { name: 'Tymna the Weaver', quantity: 1 },
        { name: 'Thrasios, Triton Hero', quantity: 1 },
      ],
      cards: [
        { name: 'Sol Ring', quantity: 1 },
        { name: 'Island', quantity: 2 },
      ],
    });
  });

  it('reads a list whose line breaks and quotes come escaped', () => {
    const deck = topdeckDeck({
      decklist: String.raw`~~Commanders~~\n1 Rograkh, Son of Rohgahh\n1 Silas Renn, Seeker Adept\n\n~~Mainboard~~\n1 An Offer You Can\'t Refuse\n1 Birgi, God of Storytelling // Harnfel, Horn of Bounty`,
      deckObj: undefined,
    });
    expect(deck).toEqual({
      commanders: [
        { name: 'Rograkh, Son of Rohgahh', quantity: 1 },
        { name: 'Silas Renn, Seeker Adept', quantity: 1 },
      ],
      cards: [
        { name: "An Offer You Can't Refuse", quantity: 1 },
        { name: 'Birgi, God of Storytelling // Harnfel, Horn of Bounty', quantity: 1 },
      ],
    });
  });

  it('prefers deckObj when it reads', () => {
    const deck = topdeckDeck({
      decklist: '~~Commanders~~\n1 Somebody Else',
      deckObj: {
        Commanders: { 'Kinnan, Bonder Prodigy': { id: 'x', count: 1 } },
        Mainboard: { 'Sol Ring': { count: 1 }, Forest: 3 },
        metadata: { game: 'Magic: The Gathering' },
      },
    });
    expect(deck).toEqual({
      commanders: [{ name: 'Kinnan, Bonder Prodigy', quantity: 1 }],
      cards: [
        { name: 'Sol Ring', quantity: 1 },
        { name: 'Forest', quantity: 3 },
      ],
    });
  });

  it('falls back to the text when deckObj does not read', () => {
    const deck = topdeckDeck({
      decklist: '~~Commanders~~\n1 Kinnan, Bonder Prodigy\n~~Mainboard~~\n1 Sol Ring',
      deckObj: { Commanders: {}, Mainboard: {} },
    });
    expect(deck?.commanders).toEqual([{ name: 'Kinnan, Bonder Prodigy', quantity: 1 }]);
  });

  it('has no deck for a link, a missing list or a list without headers', () => {
    expect(topdeckDeck({ decklist: 'https://www.moxfield.com/decks/xyz', deckObj: undefined })).toBeNull();
    expect(topdeckDeck({ decklist: null, deckObj: undefined })).toBeNull();
    expect(topdeckDeck({ decklist: '1 Kinnan, Bonder Prodigy\n1 Sol Ring', deckObj: undefined })).toBeNull();
  });
});
