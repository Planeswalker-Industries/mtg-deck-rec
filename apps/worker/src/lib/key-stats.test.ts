import { describe, expect, it } from 'vitest';
import { parseBracketRules } from '@mtg/core/commander';
import type { BracketData } from './bracket-data';
import { countedCardIds, TOPDECK_SOURCE, type CatalogCard, type CorpusConfig, type CorpusDeck } from './corpus';
import { bandStatRows, cardStatRows, globalCardCounts, identityBands, keyGroupStats, keyStatRows, tallyDecks } from './key-stats';

/** Mono-blue: every card and commander below fits it. */
const BLUE = 2;
const COMMANDER = 1;
/** A commander only TopDeck decks lead. */
const CEDH_ONLY_COMMANDER = 2;
const RHYSTIC = 10;
const PONDER = 11;
const PREVIEW = 12;
/** Game Changers: four of them lift a deck past bracket 3's limit, into the high group. */
const GAME_CHANGERS = [20, 21, 22, 23];
/** A nonbasic land, for land counts. */
const DUAL = 30;
const OTHER_COMMANDER = 3;
/** A tracked role, for role profiles. */
const RAMP = 'ramp-role';
/** A player's deck for T135: 99 cards, the first 60 of them placed by the app. */
const DECK_CARD_IDS = Array.from({ length: 99 }, (_, i) => 1000 + i);
const APP_PLACED = DECK_CARD_IDS.slice(0, 60);
const CHOSEN = DECK_CARD_IDS.slice(60);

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
    card(OTHER_COMMANDER, { canBeCommander: true, statType: 'creature' }),
    ...GAME_CHANGERS.map((id) => card(id, { gameChanger: true, manaValue: 3, statType: 'artifact' })),
    card(DUAL, { isLand: true, manaValue: 0, statType: null }),
    ...DECK_CARD_IDS.map((id) => card(id)),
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

describe('bracket group shapes (T143)', () => {
  const roles = new Map([[PONDER, [RAMP]]]);
  const tallyWithRoles = (decks: readonly CorpusDeck[], countTopdeckDecks = false) =>
    tallyDecks(stream(decks), catalog, config(countTopdeckDecks), roles, brackets);
  const LOW = deck('archidekt', [PONDER, RHYSTIC, DUAL], { basicLands: 30 });
  const HIGH = deck('archidekt', [PONDER, ...GAME_CHANGERS], { basicLands: 20 });
  const HIGH_2 = deck('archidekt', [...GAME_CHANGERS, DUAL], { basicLands: 10 });
  const CEDH = deck(TOPDECK_SOURCE, [PONDER, RHYSTIC, DUAL], { basicLands: 2 });
  const rowsOf = (rows: ReturnType<typeof bandStatRows>, key = String(COMMANDER)) =>
    Object.fromEntries(rows.filter((r) => r.key === key).map(({ key: _k, band, ...row }) => [band, row]));

  it('profiles each group over its own decks only', async () => {
    const t = await tallyWithRoles([LOW, HIGH, HIGH_2, CEDH]);
    const rows = rowsOf(bandStatRows(t.keys));
    expect(Object.keys(rows).sort()).toEqual(['cedh', 'high', 'low']);
    expect(rows.low).toEqual({
      deck_count: 1,
      role_profile: JSON.stringify({ [RAMP]: 1 }),
      curve_profile: JSON.stringify({ '1': 2 }),
      type_profile: JSON.stringify({ instant: 2 }),
      land_count: 31,
      basic_land_count: 30,
    });
    expect(rows.high).toEqual({
      deck_count: 2,
      role_profile: JSON.stringify({ [RAMP]: 0.5 }),
      curve_profile: JSON.stringify({ '1': 0.5, '3': 4 }),
      type_profile: JSON.stringify({ instant: 0.5, artifact: 4 }),
      land_count: 15.5,
      basic_land_count: 15,
    });
    expect(rows.cedh).toEqual({
      deck_count: 1,
      role_profile: JSON.stringify({ [RAMP]: 1 }),
      curve_profile: JSON.stringify({ '1': 2 }),
      type_profile: JSON.stringify({ instant: 2 }),
      land_count: 3,
      basic_land_count: 2,
    });
  });

  it('sums the counted groups to bracket_counts and counts every TopDeck deck in cedh once', async () => {
    for (const countTopdeckDecks of [false, true]) {
      const t = await tallyWithRoles([LOW, HIGH, CEDH, { ...CEDH, source: 'archidekt', sourceDeckId: 'dup' }, HIGH_2], countTopdeckDecks);
      const key = t.keys.get(String(COMMANDER));
      const rows = rowsOf(bandStatRows(t.keys));
      const counted = ['low', 'mid', 'high'].map((band) => rows[band]?.deck_count ?? 0);
      expect(counted).toEqual(key?.bands.slice(0, 3));
      expect(counted.reduce((x, y) => x + y)).toBe(key?.decks);
      expect(rows.cedh?.deck_count).toBe(1);
      expect(rows.cedh?.deck_count).toBe(key?.bands[3]);
    }
  });

  it('leaves a group without decks out, and the overall row as it was', async () => {
    const t = await tallyWithRoles([LOW]);
    expect(Object.keys(rowsOf(bandStatRows(t.keys)))).toEqual(['low']);
    const [overall] = keyStatRows(t.keys);
    const [low] = bandStatRows(t.keys);
    // One group holding every deck reads the key's own profile.
    for (const col of ['deck_count', 'role_profile', 'curve_profile', 'type_profile', 'land_count', 'basic_land_count'] as const)
      expect(low?.[col]).toEqual(overall?.[col]);
  });

  it('writes the same rows for a commander from its own decks as from the whole corpus', async () => {
    const other = (d: CorpusDeck) => ({
      ...d,
      sourceDeckId: `o${d.sourceDeckId}`,
      contentHash: `o${d.contentHash}`,
      commanderIds: [OTHER_COMMANDER],
    });
    const corpus = [LOW, other(HIGH), HIGH, CEDH, other(LOW), HIGH_2, other(CEDH)];
    const full = await tallyWithRoles(corpus);
    const one = await tallyWithRoles(corpus.filter((d) => d.commanderIds[0] === COMMANDER));
    expect(bandStatRows(one.keys)).toEqual(bandStatRows(full.keys).filter((r) => r.key === String(COMMANDER)));
  });

  it('gives the evaluation each group as the app parses its row (keyGroupStats)', async () => {
    const t = await tallyWithRoles([LOW, HIGH, HIGH_2, CEDH]);
    const parsed = bandStatRows(t.keys).map((r) => ({
      band: r.band,
      deckCount: r.deck_count,
      roleProfile: JSON.parse(r.role_profile),
      curveProfile: JSON.parse(r.curve_profile),
      typeProfile: JSON.parse(r.type_profile),
      landCount: r.land_count,
      basicLandCount: r.basic_land_count,
    }));
    expect(keyGroupStats(t.keys.get(String(COMMANDER))!)).toEqual(parsed);
  });
});

describe("a player's deck counts through the cards its owner chose (T135)", () => {
  const roles = new Map<number, string[]>(DECK_CARD_IDS.map((id) => [id, [RAMP]]));
  const tallyWithRoles = (decks: readonly CorpusDeck[]) => tallyDecks(stream(decks), catalog, config(false), roles, brackets);
  const OTHER = deck('archidekt', [PONDER, RHYSTIC, DUAL, CHOSEN[0]!, APP_PLACED[0]!], { basicLands: 30 });
  const PLAYER = deck('user', DECK_CARD_IDS, { appPlacedIds: APP_PLACED, basicLands: 1 });
  const rowsByCard = (t: Awaited<ReturnType<typeof tallyWithRoles>>) =>
    new Map(cardStatRows(t.keys, catalog, new Map(), 1).map((r) => [r.card_id, r]));
  const profiles = (row: ReturnType<typeof keyStatRows>[number] | undefined) => {
    const { deck_count: _d, source_counts: _s, deck_months: _m, bracket_counts: _b, ...rest } = row!;
    return rest;
  };

  it("adds to the chosen cards' counts and the commander's deck count, and to no marked card's count", async () => {
    const without = await tallyWithRoles([OTHER]);
    const t = await tallyWithRoles([OTHER, PLAYER]);
    expect(t.keys.get(String(COMMANDER))?.decks).toBe(2);
    expect(t.eligibleDecks).toBe(2);
    const before = rowsByCard(without);
    const after = rowsByCard(t);
    for (const id of CHOSEN) expect(after.get(id)?.decks_with).toBe((before.get(id)?.decks_with ?? 0) + 1);
    for (const id of APP_PLACED) expect(after.get(id)?.decks_with ?? 0).toBe(before.get(id)?.decks_with ?? 0);
    // A marked card the deck's commander's other decks run keeps their count, over one more eligible deck.
    expect(after.get(APP_PLACED[0]!)?.eligible_decks).toBe(2);
  });

  it("adds to no profile: roles, curve, types and lands are the other decks'", async () => {
    const without = await tallyWithRoles([OTHER]);
    const t = await tallyWithRoles([OTHER, PLAYER]);
    expect(profiles(keyStatRows(t.keys)[0])).toEqual(profiles(keyStatRows(without.keys)[0]));
    const bandProfiles = (x: typeof t) => bandStatRows(x.keys).map(({ deck_count: _d, ...row }) => row);
    expect(bandProfiles(t)).toEqual(bandProfiles(without));
    expect(bandStatRows(t.keys).reduce((n, r) => n + r.deck_count, 0)).toBe(2);
  });

  it('leaves a key or group whose every deck is marked unknown: no land target of 0, no group row', async () => {
    const t = await tallyWithRoles([PLAYER]);
    const row = keyStatRows(t.keys)[0];
    expect(row?.deck_count).toBe(1);
    expect(row?.land_count).toBeNull();
    expect(row?.basic_land_count).toBeNull();
    expect(bandStatRows(t.keys)).toEqual([]);
    expect(keyGroupStats(t.keys.get(String(COMMANDER))!)).toEqual([]);
  });

  it('reads the whole deck for its bracket', async () => {
    const built = deck('user', [PONDER, ...GAME_CHANGERS], { appPlacedIds: GAME_CHANGERS });
    const t = await tallyWithRoles([built]);
    expect(t.keys.get(String(COMMANDER))?.bands.slice(0, 3)).toEqual([0, 0, 1]);
    expect(rowsByCard(t).has(GAME_CHANGERS[0]!)).toBe(false);
  });

  it('counts a deck with no marks as before, whether the marks are null, empty or absent', async () => {
    const plain = await tallyWithRoles([OTHER, deck('user', DECK_CARD_IDS, { sourceDeckId: 'p', contentHash: 'p' })]);
    for (const appPlacedIds of [null, []]) {
      const t = await tallyWithRoles([OTHER, deck('user', DECK_CARD_IDS, { sourceDeckId: 'p', contentHash: 'p', appPlacedIds })]);
      expect(keyStatRows(t.keys)).toEqual(keyStatRows(plain.keys));
      expect(cardStatRows(t.keys, catalog, new Map(), 1)).toEqual(cardStatRows(plain.keys, catalog, new Map(), 1));
    }
  });

  it("subtracts the marks in the deck's order (countedCardIds)", () => {
    expect(countedCardIds({ cardIds: [5, 3, 9, 1], appPlacedIds: [9, 5] })).toEqual([3, 1]);
    expect(countedCardIds({ cardIds: [5, 3], appPlacedIds: null })).toEqual([5, 3]);
    expect(countedCardIds({ cardIds: [5, 3], appPlacedIds: [5, 3] })).toEqual([]);
  });
});
