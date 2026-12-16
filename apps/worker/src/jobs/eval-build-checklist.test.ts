import { describe, expect, it } from 'vitest';
import { parseBracketRules, type BracketBand } from '@mtg/core/commander';
import type { StatTargets } from '@mtg/core/contract';
import { statTargetsFor } from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { TOPDECK_SOURCE, type CatalogCard } from '../lib/corpus';
import { groupTargetsOver, servedTargets, type ServedTargetsInput } from './eval-build-checklist';
import { aggregate, buildTraining, setModel, type Data, type EvalDeck, type Settings } from './eval-holdout';

describe('bracket group targets in the evaluation (T143)', () => {
  const WHITE = 1;
  const COMMANDER = 1;
  const SPELL = 10;
  const GAME_CHANGER = 11;
  /** Decks per counted group: over minDecks, so each group's share moves its targets. */
  const DECKS_PER_GROUP = 80;
  /** TopDeck decks: under minDecks, so the cedh group is too small to move the targets. */
  const TOPDECK_DECKS = 10;
  /** Casual decks run more basics than mid decks: the groups' land targets differ. */
  const LOW_BASICS = 36;
  const MID_BASICS = 30;
  const catalogCard = (id: number, canBeCommander = false): CatalogCard => ({
    id,
    name: `Card ${id}`,
    colorIdentity: WHITE,
    canBeCommander,
    legal: true,
    isBasicLand: false,
    slug: `card-${id}`,
    partnerKind: null,
    partnerQualifier: null,
    releaseMonth: '2020-01',
    manaValue: 2,
    isLand: false,
    statType: canBeCommander ? 'creature' : 'sorcery',
    gameChanger: id === GAME_CHANGER,
  });
  const ids = [COMMANDER, SPELL, GAME_CHANGER];
  // Only what counting decks and modelling a commander read.
  const data = {
    catalog: new Map(ids.map((id) => [id, catalogCard(id, id === COMMANDER)])),
    cards: new Map(ids.map((id) => [id, { legal: true, isBasicLand: false, colorIdentity: WHITE }])),
    facts: new Map(ids.map((id) => [id, { identity: WHITE, releaseMonth: '2020-01' }])),
    roles: new Map(),
    gameChangers: new Set([GAME_CHANGER]),
    pages: new Map(),
  } as unknown as Data;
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
  const settingsWith = (bandTargets: boolean) =>
    ({
      corpus: { shrinkAlpha: 20, minDecks: 50, fullDecks: 200, partnerPoolWeight: 0.25, edhrecPriorCap: 0, severeSynergyScore: 0.2 },
      scoring: {
        corpus: { synergyScale: 0.3, synergyShare: 0.6, baselineWeight: 0.5, neutralValue: 0.5, bandTargets },
        skeleton: { typicalNonlandCards: 63 },
      },
      pairPoolDepth: 500,
    }) as unknown as Settings;

  let next = 0;
  const deck = (cardIds: number[], basicLands: number, source = 'archidekt'): EvalDeck => {
    next++;
    return {
      id: `${source}:${next}`,
      source,
      sourceDeckId: String(next),
      key: String(COMMANDER),
      commanderIds: [COMMANDER],
      identity: WHITE,
      month: '2026-08',
      cardIds,
      basicLands,
      contentHash: String(next),
    };
  };
  // Casual decks (no Game Changer: bracket 2) and mid decks (one: bracket 3), by our estimate.
  const training = [
    ...Array.from({ length: DECKS_PER_GROUP }, () => deck([SPELL], LOW_BASICS)),
    ...Array.from({ length: DECKS_PER_GROUP }, () => deck([SPELL, GAME_CHANGER], MID_BASICS)),
  ];
  const topdeck = Array.from({ length: TOPDECK_DECKS }, () => deck([SPELL, GAME_CHANGER], MID_BASICS, TOPDECK_SOURCE));
  /** A held-out deck: never in a group's profile. */
  const heldOut = deck([SPELL], 0);
  const modelWith = (bandTargets: boolean) =>
    setModel([COMMANDER], buildTraining(aggregate(training, data, brackets, topdeck), data), settingsWith(bandTargets), data);

  const today: StatTargets = {
    source: 'commander',
    label: 'Training decks',
    lands: 34,
    basicLands: 33,
    roles: [],
    curve: [0, 0, 30],
    types: [],
    colourSourceCap: null,
    bracketLimits: {} as StatTargets['bracketLimits'],
  };
  const inputOf = (model: ReturnType<typeof modelWith>): ServedTargetsInput => ({
    model,
    genericRoles: [],
    typicalCurve: { '2': 30 },
    typicalTypes: { creature: 24, sorcery: 8 },
    commanderTypes: { sorcery: 1.5 },
    build: { landCounts: [36, 36], basicLandCounts: [30, 30], colourSourceCaps: [null, null] } as ServedTargetsInput['build'],
    brackets,
  });

  it("profiles each group from the training decks by our estimate, TopDeck's in cedh", () => {
    const { groups } = modelWith(false);
    expect(Object.keys(groups).sort()).toEqual(['cedh', 'low', 'mid']);
    expect(groups.low?.deckCount).toBe(DECKS_PER_GROUP);
    expect(groups.mid?.deckCount).toBe(DECKS_PER_GROUP);
    expect(groups.cedh?.deckCount).toBe(TOPDECK_DECKS);
    // The held-out deck has no basics: counted, it would pull the low group's under LOW_BASICS.
    expect(heldOut.basicLands).toBe(0);
    expect(groups.low?.basicLandCount).toBe(LOW_BASICS);
    expect(groups.mid?.basicLandCount).toBe(MID_BASICS);
  });

  it('puts the groups on the corpus only with the switch on, as the app does', () => {
    expect(modelWith(false).corpus.groups).toBeUndefined();
    const on = modelWith(true);
    expect(on.corpus.groups).toEqual(on.groups);
  });

  it("grades against the app's own blend, on or off, and reads today's for a group too small to move it", () => {
    const model = modelWith(false);
    const app = statTargetsFor({
      ...inputOf(model),
      corpus: { ...model.corpus, groups: model.groups, ownDeckCount: model.ownDeckCount, borrowedDeckCount: model.borrowedDeckCount },
      colourCount: 1,
      bracketRules: brackets.rules,
      bracketCards: brackets.cards,
      commanderLabel: 'Training',
    });
    const graded = groupTargetsOver(today, servedTargets(inputOf(model)));
    expect(Object.keys(app.groups ?? {}).sort()).toEqual(['low', 'mid']);
    for (const band of ['low', 'mid'] as BracketBand[]) {
      const { source, label, lands, basicLands, roles, curve, types } = graded.get(band)!;
      expect({ source, label, lands, basicLands, roles, curve, types }).toEqual(app.groups?.[band]);
      expect(graded.get(band)?.colourSourceCap).toBe(today.colourSourceCap);
    }
    expect(graded.get('low')!.basicLands).toBeGreaterThan(graded.get('mid')!.basicLands);
    expect(graded.get('cedh')).toBe(today);
    expect(graded.get('high')).toBe(today);
    expect(groupTargetsOver(today, servedTargets(inputOf(modelWith(true))))).toEqual(graded);
  });
});
