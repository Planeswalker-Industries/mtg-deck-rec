import { describe, expect, it } from 'vitest';
import { looksLikeDek, parseDek } from './dek';

const DEK = `<?xml version="1.0" encoding="utf-8"?>
<Deck xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <NetDeckID>0</NetDeckID>
  <Cards CatID="1" Quantity="2" Sideboard="false" Name="Sol Ring" Annotation="0" />
  <Cards CatID="2" Quantity="1" Sideboard="true" Name="Urza&apos;s Saga" Annotation="0"/>
  <Cards Name='Fire/Ice' Sideboard='false' Quantity='1' CatID='3' />
</Deck>`;

describe('parseDek', () => {
  it('reads names, quantities and the sideboard, whatever the attribute order', () => {
    expect(parseDek(DEK).map(({ name, quantity, sideboard }) => [name, quantity, sideboard])).toEqual([
      ['Sol Ring', 2, false],
      ["Urza's Saga", 1, true],
      ['Fire // Ice', 1, false],
    ]);
  });

  it('reports a quantity it cannot read instead of guessing', () => {
    expect(parseDek('<Deck><Cards Quantity="lots" Name="Island" /></Deck>')).toEqual([
      { name: 'Island', quantity: null, quantityText: 'lots', sideboard: false },
    ]);
  });

  it('keeps numbered entities and a > inside a name, and leaves a name with several slashes alone', () => {
    const names = parseDek('<Deck><Cards Name="A &#38; B > C" /><Cards Name="Who/What/When/Where/Why" /></Deck>').map((c) => c.name);
    expect(names).toEqual(['A & B > C', 'Who/What/When/Where/Why']);
  });
});

describe('looksLikeDek', () => {
  it('knows a deck file from a decklist', () => {
    expect(looksLikeDek(DEK)).toBe(true);
    expect(looksLikeDek('Deck\n1 Sol Ring')).toBe(false);
  });
});
