import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, OracleId } from '../contract';
import { withOffColorPartners, type BuilderSearchQuery } from './partner-results';

const card = (id: number, name: string, colorIdentity: string, over: Partial<CardSummary> = {}): CardSummary => ({
  id: id as CardId,
  oracleId: `oracle-${id}` as OracleId,
  name,
  slug: name.toLowerCase().replace(/\W+/g, '-'),
  manaValue: 1,
  manaCost: '{1}',
  typeLine: 'Legendary Enchantment — Background',
  colorIdentity,
  images: null,
  gameChanger: false,
  released: true,
  keywords: [],
  price: null,
  ...over,
});

const query = (over: Partial<BuilderSearchQuery> = {}): BuilderSearchQuery => ({
  name: '',
  cardTypes: ['legendary', 'enchantment'],
  manaValues: [],
  sort: 'name_asc',
  ...over,
});

const names = (cards: readonly CardSummary[]) => cards.map((c) => c.name);

// A green commander's results, and its Backgrounds: two green (found by the search), two red, one white.
const acolyte = card(1, 'Acolyte of Bahamut', 'G');
const hermit = card(2, 'Cloakwood Hermit', 'G');
const outlander = card(3, 'Hardy Outlander', 'G');
const brawler = card(10, 'Tavern Brawler', 'R');
const artisan = card(11, 'Guild Artisan', 'R');
const heritage = card(12, 'Noble Heritage', 'W', { manaValue: 2 });
const partners = [acolyte, hermit, brawler, artisan, heritage];

describe('withOffColorPartners', () => {
  it('puts off-colour partners in name order among the results', () => {
    const merged = withOffColorPartners([acolyte, hermit, outlander], partners, 'G', query(), false);
    expect(names(merged)).toEqual([
      'Acolyte of Bahamut',
      'Cloakwood Hermit',
      'Guild Artisan',
      'Hardy Outlander',
      'Noble Heritage',
      'Tavern Brawler',
    ]);
  });

  it('keeps partners past the last result for the next page', () => {
    const merged = withOffColorPartners([acolyte, hermit, outlander], partners, 'G', query(), true);
    expect(names(merged)).toEqual(['Acolyte of Bahamut', 'Cloakwood Hermit', 'Guild Artisan', 'Hardy Outlander']);
  });

  it('follows the Z to A order', () => {
    const merged = withOffColorPartners([outlander, hermit, acolyte], partners, 'G', query({ sort: 'name_desc' }), false);
    expect(names(merged)).toEqual([
      'Tavern Brawler',
      'Noble Heritage',
      'Hardy Outlander',
      'Guild Artisan',
      'Cloakwood Hermit',
      'Acolyte of Bahamut',
    ]);
  });

  it('applies the name, type and mana value filters', () => {
    expect(names(withOffColorPartners([], partners, 'G', query({ name: 'tav' }), false))).toEqual(['Tavern Brawler']);
    expect(names(withOffColorPartners([], partners, 'G', query({ manaValues: [2] }), false))).toEqual(['Noble Heritage']);
    expect(withOffColorPartners([], partners, 'G', query({ cardTypes: ['creature'] }), false)).toEqual([]);
  });

  it('adds nothing a search in the colours already found, nor anything without partners', () => {
    const results = [acolyte, hermit];
    expect(withOffColorPartners(results, [], 'G', query(), false)).toEqual(results);
    expect(withOffColorPartners(results, partners, 'WUBRG', query(), false)).toEqual(results);
  });
});
