import { describe, expect, it } from 'vitest';
import { parseBracketRules } from '@mtg/core/commander';
import type { BracketData } from './bracket-data';
import { TOPDECK_SOURCE, type CatalogCard, type CorpusConfig, type CorpusDeck } from './corpus';
import { cardStatRows, globalCardCounts, identityBands, keyStatRows, tallyDecks } from './key-stats';

/** Mono-blue: every card and commander below fits it. */
const BLUE = 2;
const COMMANDER = 1;
/** A commander only TopDeck decks lead. */
const CEDH_ONLY_COMMANDER = 2;
const RHYSTIC = 10;
const PONDER = 11;
const PREVIEW = 12;

const card = (id: number, over: Partial<CatalogCard> = {}): CatalogCard => ({
  id,
  name: `Card ${id}`,
  colorIdentity: BLUE,
  canBeCommander: false,
  legal: true,
  isBasicLand: false,
  slug: `card-${id}`,
  partnerKind: null,
  partnerQualifier: null,
  releaseMonth: '2020-01',
  manaValue: 1,
  isLand: false,
  statType: 'instant',
  gameChanger: false,
  ...over,
});

const catalog = new Map<number, CatalogCard>(
  [
    card(COMMANDER, { canBeCommander: true, statType: 'creature' }),
    card(CEDH_ONLY_COMMANDER, { canBeCommander: true, statType: 'creature' }),
    card(RHYSTIC),
    card(PONDER),
    card(PREVIEW, { releaseMonth: '2026-11' }),
  ].map((c) => [c.id, c]),
);

const brackets: BracketData = {
  rules: parseBracketRules({
    massLandDenialTagIds: [],
    extraTurnTagIds: [],
    massLandDenialFromBracket: 4,
    maxExtraTurnCards: {},
    extraTurnLoopResults: [],
    extraTurnLoopFromBracket: 4,
    gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
    categoryLimits: {},
    twoCardComboFromBracket: 1,
  }),
  cards: { massLandDenial: new Set(), extraTurns: new Set() },
  combosByCard: new Map(),
};

const config = (countTopdeckDecks: boolean) => ({ maxUnresolvedCards: 0, countTopdeckDecks }) as CorpusConfig;

let nextId = 0;
const deck = (source: string, cardIds: number[], over: Partial<CorpusDeck> = {}): CorpusDeck => ({
  source,
  sourceDeckId: String(++nextId),
  commanderIds: [COMMANDER],
  cardIds,
  month: '2026-10',
  contentHash: `hash-${nextId}`,
  basicLands: 30,
  ...over,
});

async function* stream(decks: readonly CorpusDeck[]): AsyncGenerator<CorpusDeck> {
  yield* decks;
}

const tally = (decks: readonly CorpusDeck[], countTopdeckDecks = false) =>
  tallyDecks(stream(decks), catalog, config(countTopdeckDecks), new Map(), brackets);

const ARCHIDEKT = [deck('archidekt', [RHYSTIC, PONDER]), deck('archidekt', [PONDER])];
const TOPDECK = [
  deck(TOPDECK_SOURCE, [RHYSTIC, PONDER, PREVIEW]),
  deck(TOPDECK_SOURCE, [RHYSTIC]),
  deck(TOPDECK_SOURCE, [RHYSTIC], { commanderIds: [CEDH_ONLY_COMMANDER] }),
];

describe('the cedh group (T139)', () => {
  it('counts TopDeck decks in cedh alone while the corpus leaves them out', async () => {
    const without = await tally(ARCHIDEKT);
    const withTopdeck = await tally([...TOPDECK, ...ARCHIDEKT]);

    // Everything the rates read is as it was without TopDeck's decks.
    const counted = (t: typeof without) => ({
      eligibleDecks: t.eligibleDecks,
      excluded: t.excluded,
      keys: keyStatRows(t.keys).map(({ bracket_counts: _b, ...row }) => row),
      cards: cardStatRows(t.keys, catalog, new Map(), 1).map(({ band_cedh: _c, ...row }) => row),
    });
    expect(counted(withTopdeck)).toEqual(counted(without));

    const key = withTopdeck.keys.get(String(COMMANDER));
    expect(key?.decks).toBe(2);
    expect(key?.bands.slice(0, 3)).toEqual(without.keys.get(String(COMMANDER))?.bands.slice(0, 3));
    expect(key?.bands[3]).toBe(2);
    expect(without.keys.get(String(COMMANDER))?.bands[3]).toBe(0);

    const rows = new Map(cardStatRows(withTopdeck.keys, catalog, new Map(), 1).map((r) => [r.card_id, r]));
    expect(rows.get(RHYSTIC)?.band_cedh).toBe(2);
    expect(rows.get(PONDER)?.band_cedh).toBe(1);
    // No counted deck runs the preview, so it has no row, and its cEDH deck counts nowhere.
    expect(rows.has(PREVIEW)).toBe(false);
  });

  it('gives a key only TopDeck decks lead no stats', async () => {
    const t = await tally([...TOPDECK, ...ARCHIDEKT]);
    expect(t.keys.has(String(CEDH_ONLY_COMMANDER))).toBe(false);
  });

  it('sums cedh per identity and per card over the counted keys, beside the counted bands', async () => {
    const t = await tally([...TOPDECK, ...ARCHIDEKT]);
    expect(identityBands(t.keys)[BLUE]?.[3]).toBe(2);
    const { decksWith, bandsWith } = globalCardCounts(t.keys);
    expect(decksWith.get(RHYSTIC)).toBe(1);
    expect(bandsWith.get(RHYSTIC)?.[3]).toBe(2);
  });

  it('counts a card in cedh only from its first-printing month', async () => {
    const t = await tally([deck('archidekt', [PREVIEW], { month: '2026-11' }), deck(TOPDECK_SOURCE, [PREVIEW], { month: '2026-10' })]);
    expect(t.keys.get(String(COMMANDER))?.cedhCards.get(PREVIEW)).toBeUndefined();
    expect(t.keys.get(String(COMMANDER))?.bands[3]).toBe(1);
  });

  it('keeps counting TopDeck decks in their band when the corpus counts them, and in cedh too', async () => {
    const t = await tally([...TOPDECK, ...ARCHIDEKT], true);
    const key = t.keys.get(String(COMMANDER));
    expect(key?.decks).toBe(4);
    expect(key?.bands[2]).toBe(2);
    expect(key?.bands[3]).toBe(2);
    expect(t.keys.get(String(CEDH_ONLY_COMMANDER))?.bands[3]).toBe(1);
  });

  it('leaves exclusion counts to the counted sources', async () => {
    const offColour = deck(TOPDECK_SOURCE, [999]);
    const t = await tally([offColour, ...ARCHIDEKT]);
    expect(t.excluded.unresolved_cards).toBe(0);
  });
});
