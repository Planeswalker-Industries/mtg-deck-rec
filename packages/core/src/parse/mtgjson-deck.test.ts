import { describe, expect, it } from 'vitest';
import { deckFileKey, mtgjsonDeck, preconKey, withoutRepeats, type MtgjsonPrecon } from './mtgjson-deck';

const card = (oracleId: string, count = 1, name = `Card ${oracleId}`) => ({ name, count, identifiers: { scryfallOracleId: oracleId } });
const file = (over: Record<string, unknown> = {}) => ({
  meta: {},
  data: {
    name: "Assassin's Élan",
    code: 'TRC',
    type: 'Commander Deck',
    releaseDate: '2026-11-13',
    source: 'https://magic.wizards.com/en/news/x',
    commander: [card('c')],
    mainBoard: [...Array.from({ length: 60 }, (_, i) => card(`m${i}`)), card('forest', 20), card('forest', 19)],
    ...over,
  },
});
const precon = (over?: Record<string, unknown>): MtgjsonPrecon => {
  const result = mtgjsonDeck(file(over));
  if (result.kind !== 'precon') throw new Error(JSON.stringify(result));
  return result.precon;
};

describe('mtgjsonDeck', () => {
  it('reads a precon: slug with its set, commander among the cards, printings of one card summed', () => {
    const deck = precon();
    expect(deck).toMatchObject({ slug: 'assassins-elan-trc', setCode: 'trc', releasedOn: '2026-11-13', commanders: ['c'] });
    expect(deck.cards).toHaveLength(62);
    expect(deck.cards.find((c) => c.oracleId === 'forest')?.quantity).toBe(39);
    expect(deck.cards.some((c) => c.oracleId === 'c')).toBe(true);
  });
  it('passes over every other product', () => {
    for (const type of ['Theme Deck', 'MTGO Commander Deck']) expect(mtgjsonDeck(file({ type }))).toEqual({ kind: 'other' });
  });
  it("doesn't take a file that says no type for another product", () => {
    for (const broken of [file({ type: undefined }), file({ type: null }), file({ type: '' }), {}, null, 'x'])
      expect(mtgjsonDeck(broken)).toMatchObject({ kind: 'malformed' });
  });
  it('says what is wrong with a precon it cannot read, rather than storing part of it', () => {
    expect(mtgjsonDeck(file({ mainBoard: [card('a', 98)] }))).toEqual({ kind: 'malformed', why: "Assassin's Élan: 99 cards" });
    expect(mtgjsonDeck(file({ commander: [] }))).toMatchObject({ kind: 'malformed' });
    expect(mtgjsonDeck(file({ mainBoard: [{ name: 'No id', count: 99 }] }))).toMatchObject({ kind: 'malformed' });
    expect(mtgjsonDeck(file({ releaseDate: 'soon' }))).toMatchObject({ kind: 'malformed' });
  });
  it('drops a source that is not a web address', () => {
    expect(precon({ source: 'javascript:alert(1)' }).sourceUrl).toBeNull();
  });
});

describe('deckFileKey', () => {
  it("matches a deck's slug, whatever its name holds", () => {
    expect(deckFileKey('AllDeckFiles/WeAreTheBorg_TRC.json')).toBe(preconKey('we-are-the-borg-trc'));
    expect(deckFileKey('AllDeckFiles/AssassinsElan_TRC.json')).toBe(preconKey(precon().slug));
    expect(deckFileKey('20WaysToWin_SLD.json')).toBe(preconKey('20-ways-to-win-sld'));
  });
});

describe('withoutRepeats', () => {
  it("keeps the plain deck of a Collector's Edition pair, and same-named decks of two sets", () => {
    const plain = precon({ name: 'Klingon Fury' });
    const collector = precon({ name: "Klingon Fury Collector's Edition" });
    const reprint = precon({ name: 'Klingon Fury', code: 'CMA' });
    expect(withoutRepeats([collector, plain, reprint]).map((d) => d.slug)).toEqual(['klingon-fury-trc', 'klingon-fury-cma']);
  });
});
