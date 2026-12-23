import { describe, expect, it } from 'vitest';
import { parseDecklist } from './decklist';
import { elementBody, htmlText, linkedDecklist } from './linked-deck';

describe('linkedDecklist', () => {
  it('writes text the decklist parser reads back, printings and finishes included', () => {
    const text = linkedDecklist([
      { name: 'Sol  Ring', quantity: 1, board: 'main', setCode: 'c21', collectorNumber: '263', finish: 'foil' },
      { name: 'Chulane, Teller of Tales', quantity: 1, board: 'commander' },
      { name: 'Forest', quantity: 9, board: 'main', setCode: 'not a set', collectorNumber: '1' },
      { name: 'Jegantha, the Wellspring', quantity: 1, board: 'companion' },
    ]);
    const { lines } = parseDecklist(text ?? '');
    expect(lines.map((l) => [l.section, l.quantity, l.name, l.setCode, l.collectorNumber, l.finish])).toEqual([
      ['commander', 1, 'Chulane, Teller of Tales', undefined, undefined, undefined],
      ['companion', 1, 'Jegantha, the Wellspring', undefined, undefined, undefined],
      ['main', 1, 'Sol Ring', 'C21', '263', 'foil'],
      ['main', 9, 'Forest', undefined, undefined, undefined],
    ]);
  });

  it('leaves the commander open when no card is marked, so the app asks for it', () => {
    const text = linkedDecklist([{ name: 'Krenko, Mob Boss', quantity: 1, board: 'main' }]) ?? '';
    const { lines, commanderGuessed } = parseDecklist(text, { askForCommander: true });
    expect(lines.map((l) => l.section)).toEqual(['main']);
    expect(commanderGuessed).toBe(false);
  });

  it.each([
    ['no cards', []],
    ['only a commander', [{ name: 'Krenko, Mob Boss', quantity: 1, board: 'commander' as const }]],
    ['a card with no name', [{ name: ' ', quantity: 1, board: 'main' as const }]],
    ['a card with no quantity', [{ name: 'Sol Ring', quantity: Number.NaN, board: 'main' as const }]],
  ])('is null for %s', (_what, cards) => {
    expect(linkedDecklist(cards)).toBeNull();
  });
});

describe('htmlText', () => {
  it('decodes entities, leaving ones it does not know', () => {
    expect(htmlText('Akroma&#39;s&nbsp;Will &amp; Wind&#x27;s &bogus; &#99999999;')).toBe("Akroma's Will & Wind's &bogus; &#99999999;");
  });
});

describe('elementBody', () => {
  it('reads the first element whose attributes match', () => {
    const html = '<table class="a"><tr></tr></table><table class="b">two</table><table class="b">three</table>';
    expect(elementBody(html, 'table', (attributes) => attributes.includes('"b"'))).toBe('two');
    expect(elementBody(html, 'table', (attributes) => attributes.includes('"c"'))).toBeNull();
    expect(elementBody('<table class="b">never closed', 'table', () => true)).toBeNull();
    expect(elementBody('<table class="b"', 'table', () => true)).toBeNull();
  });
});
