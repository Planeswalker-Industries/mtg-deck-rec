import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, DeckSection, ResolvedLine } from '../../contract';
import { parseDecklist } from '../../parse';
import { pairGuessedPartner } from './pasted-pair';
import type { PartnerFacts } from './validate';

/** The pair rules read names and partner kinds; everything else on a card is filler here. */
const FACTS: Record<string, Omit<PartnerFacts, 'name'>> = {
  'Thrasios, Triton Hero': { partnerKind: 'partner', partnerQualifier: null },
  'Tymna the Weaver': { partnerKind: 'partner', partnerQualifier: null },
  'Pir, Imaginative Rascal': { partnerKind: 'partner_with', partnerQualifier: 'Toothy, Imaginary Friend' },
  'Toothy, Imaginary Friend': { partnerKind: 'partner_with', partnerQualifier: 'Pir, Imaginative Rascal' },
  "Abdel Adrian, Gorion's Ward": { partnerKind: 'choose_background', partnerQualifier: null },
  'Candlekeep Sage': { partnerKind: 'background', partnerQualifier: null },
  'The Tenth Doctor': { partnerKind: 'doctor', partnerQualifier: null },
  'Rose Tyler': { partnerKind: 'doctors_companion', partnerQualifier: null },
  'Chulane, Teller of Tales': { partnerKind: null, partnerQualifier: null },
  'Sol Ring': { partnerKind: null, partnerQualifier: null },
};
const names = Object.keys(FACTS);
const idOf = (name: string) => (names.indexOf(name) + 1) as CardId;

/** Parses a list and resolves every line, as `resolveDecklist` does with the catalog. */
function resolve(text: string): { lines: ResolvedLine[]; guessed: boolean } {
  const parsed = parseDecklist(text);
  const lines = parsed.lines.map((line): ResolvedLine => ({
    line,
    resolution: { status: 'resolved', card: { id: idOf(line.name), name: line.name } as CardSummary, via: 'exact' },
  }));
  return { lines, guessed: parsed.commanderGuessed };
}
/** Pastes the text and pairs, as `resolveDecklist` does. */
const paste = (text: string) => {
  const { lines, guessed } = resolve(text);
  return pairGuessedPartner(lines, guessed, factsOf);
};
const factsOf = (id: CardId): PartnerFacts | undefined => {
  const name = names[id - 1];
  const facts = name ? FACTS[name] : undefined;
  return name && facts ? { name, ...facts } : undefined;
};
const sections = (lines: ResolvedLine[]): [string, DeckSection][] => lines.map((l) => [l.line.name, l.line.section]);

describe('pairGuessedPartner', () => {
  it('makes the second card the other commander when both have Partner', () => {
    const lines = paste('1 Thrasios, Triton Hero\n1 Tymna the Weaver\n1 Sol Ring');
    expect(sections(lines)).toEqual([
      ['Thrasios, Triton Hero', 'commander'],
      ['Tymna the Weaver', 'commander'],
      ['Sol Ring', 'main'],
    ]);
  });

  it('pairs Partner with only with the card it names', () => {
    expect(sections(paste('1 Pir, Imaginative Rascal\n1 Toothy, Imaginary Friend'))).toEqual([
      ['Pir, Imaginative Rascal', 'commander'],
      ['Toothy, Imaginary Friend', 'commander'],
    ]);
    expect(sections(paste('1 Pir, Imaginative Rascal\n1 Tymna the Weaver'))[1]).toEqual(['Tymna the Weaver', 'main']);
  });

  it('pairs a Choose a Background commander with a Background, either order', () => {
    expect(sections(paste("1 Abdel Adrian, Gorion's Ward\n1 Candlekeep Sage"))[1]).toEqual(['Candlekeep Sage', 'commander']);
    expect(sections(paste("1 Candlekeep Sage\n1 Abdel Adrian, Gorion's Ward"))[1]).toEqual(["Abdel Adrian, Gorion's Ward", 'commander']);
  });

  it("pairs a Doctor with a Doctor's companion", () => {
    expect(sections(paste('1 The Tenth Doctor\n1 Rose Tyler'))[1]).toEqual(['Rose Tyler', 'commander']);
  });

  it('leaves the second card in the deck when the pair is not legal', () => {
    expect(sections(paste('1 Thrasios, Triton Hero\n1 Candlekeep Sage'))[1]).toEqual(['Candlekeep Sage', 'main']);
    expect(sections(paste('1 Chulane, Teller of Tales\n1 Thrasios, Triton Hero'))[1]).toEqual(['Thrasios, Triton Hero', 'main']);
  });

  it('leaves a named commander alone', () => {
    const { lines, guessed } = resolve('Commander\n1 Thrasios, Triton Hero\n\nDeck\n1 Tymna the Weaver');
    expect(pairGuessedPartner(lines, guessed, factsOf)).toBe(lines);
  });

  it('only looks at the very next line, and only at one copy', () => {
    expect(sections(paste('1 Thrasios, Triton Hero\n1 Sol Ring\n1 Tymna the Weaver'))[2]).toEqual(['Tymna the Weaver', 'main']);
    expect(sections(paste('1 Thrasios, Triton Hero\n2 Tymna the Weaver'))[1]).toEqual(['Tymna the Weaver', 'main']);
  });
});
