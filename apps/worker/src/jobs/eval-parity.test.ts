import { expect, it, vi } from 'vitest';
import {
  byStaple,
  fitEase,
  learnedAddFeatures,
  learnedAddBreakdown,
  LEARNED_ADD_FEATURES_V2,
  rankSwaps,
  LEARNED_ADD_FEATURES_V4,
  neighbourIndex,
  packedEaseRows,
  pmiIndex,
  rankAdds,
  type CardPlayRates,
  type RankCard,
  type RankCorpus,
  type LearnedRanker,
} from '@mtg/core/scoring';

import { TEST_CORPUS_SETTINGS, TEST_SCORING } from '../../../../packages/core/src/scoring/test-config';
import { logError } from '../../../web/src/lib/server/error-log';
import { selectDeckScoring } from '../../../web/src/lib/server/scoring-config';
import { evalEaseContext } from './eval-ease';
import { contextFor, suggestedAdds, type EvalDeck, type SetModel, type Data, type Settings } from './eval-holdout';
import { fittedAddInputs } from './eval-ranker';

// Mock the defining module so the barrel export and rank.ts observe the same spy.
vi.mock('../../../../packages/core/src/scoring/learned-adds', { spy: true });
vi.mock('../../../web/src/lib/server/error-log', () => ({ logError: vi.fn() }));

// Synthetic row isolates the pair and model columns. The test compares every input before scoring.
const names = [...LEARNED_ADD_FEATURES_V4];
const ease = { ridgeShare: 0.25, maxItems: 1000, minSupport: 1, minDecks: 2, links: 50, neutralQuantile: 0.9 };
const learned: LearnedRanker = {
  version: 4,
  features: names,
  weights: names.map((n) => Number(n === 'pair affinity' || n === 'ease' || n === 'ease colour fallback')),
  mean: names.map(() => 0),
  scale: names.map(() => 1),
  calibration: { slope: 1, intercept: 0 },
  params: { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6, bandMatched: true },
  ease,
  fittedOn: 'synthetic',
};
const scoring = { ...TEST_SCORING, affinity: { ...TEST_SCORING.affinity, addPairGatePlayedMin: 0.01 } };
const corpus: RankCorpus = {
  settings: TEST_CORPUS_SETTINGS,
  confidence: 'full',
  effectiveDeckCount: 500,
  roleProfile: {},
  curveProfile: {},
  prior: null,
  bandDeckCounts: [300, 150, 50, 50],
};
const rates = (id: number): CardPlayRates => ({
  baseline: 0.05,
  baselineDeckCount: 5000,
  commanderDeckCount: 500,
  commanderRate: { inclusion: 0.2, synergy: 0.15 },
  hasExternalPrior: false,
  evidence: { scope: 'commander', decksWith: 100, commanderDeckCount: 500, inclusionRate: 0.2, synergy: 0.15, limited: false },
  bandDecksWith: id === 2 || id === 10 ? [100, 0, 0, 0] : [0, 0, 5, 20],
});
const visible = [1, 10];
const candidates = [2, 3, 4];
const cards = new Map(
  [...visible, ...candidates].map((id) => [
    id,
    {
      summary: {
        id,
        name: 'Card ' + id,
        typeLine: 'Artifact',
        manaValue: 2,
        gameChanger: false,
        released: true,
        keywords: [],
        price: null,
      },
      colorIdentity: 1,
      legal: true,
      isBasicLand: false,
    } as unknown as RankCard,
  ]),
);
const deck = { commanderIds: [100], cardIds: visible, month: '2026-12' } as EvalDeck;
const data = { cards, facts: new Map(), roles: new Map(), roleTargets: [], staples: new Map() } as unknown as Data;
const training = [
  [1, 2],
  [1, 3],
  [1, 3, 10],
];
const model = fitEase(training, { lambdaShare: ease.ridgeShare, maxItems: ease.maxItems, minSupport: ease.minSupport })!;
const asked = { bracket: 3 as const, month: deck.month };

it.each(['own', 'global'] as const)(
  'matches fitted, holdout and served v4 features and order for %s pairs, leaving Fix ungated',
  (source) => {
    const pairs = pmiIndex([
      [1, 2, 20],
      [1, 3, 5],
      [10, 3, 20],
    ]);
    const affinity = {
      lifts: { own: source === 'own' ? pairs : pmiIndex([]), global: source === 'global' ? pairs : pmiIndex([]) },
      weights: new Map(visible.map((id) => [id, { rate: 0.2, keyDecks: 50 }])),
      neighbours: [],
    };
    const set: SetModel = {
      corpus,
      ordered: candidates,
      mask: 1,
      rates,
      affinityFor: () => affinity,
      groups: {},
      ownDeckCount: 500,
      borrowedDeckCount: 0,
      colours: candidates,
    };
    const settings = { scoring, deckScoring: { ...scoring, learned } } as Settings;
    const colour = source === 'global';
    const easeFor = (ids: readonly number[], pool: readonly number[]) =>
      evalEaseContext({ model, colour, copies: neighbourIndex(training) }, ids, pool, ease.links, ease.neutralQuantile, []);
    const inputs = fittedAddInputs(candidates, candidates, visible, set, settings, data, asked, affinity, easeFor(visible, candidates));
    const vectors = inputs.map((input) => Array.from(learnedAddFeatures(input, learned)));
    const payload = {
      format: 1,
      colour,
      card_ids: Array.from(model.items),
      rows: [...packedEaseRows(model, visible, colour ? null : ease.links)].map(([id, row]) => [id, Buffer.from(row).toString('base64')]),
    };
    const app = selectDeckScoring({ scoring, ease: { ...ease, enabled: true }, deckLearned: learned }, 'add', payload, visible);
    expect(app.scoring.learned?.version).toBe(4);
    const spy = vi.mocked(learnedAddBreakdown).mockClear();
    try {
      const read = () => spy.mock.calls.map(([x]) => Array.from(x));
      const served = rankAdds({
        ...app,
        context: contextFor(deck, visible, asked.bracket),
        poolIds: candidates,
        cards,
        rates: new Map(candidates.map((id) => [id, rates(id)])),
        deckRates: new Map(visible.map((id) => [id, rates(id)])),
        affinity,
        corpus,
        roles: new Map(),
        roleTags: new Map(),
        roleTargets: [],
        ownedBoost: 0,
        availability: null,
        month: deck.month,
        limitPerCategory: 10,
      })
        .groups.flatMap((g) => g.suggestions)
        .sort((a, b) => b.score.total - a.score.total || byStaple(a.score, b.score));
      expect(read()).toEqual(vectors);
      spy.mockClear();
      const graded = suggestedAdds(deck, visible, set, settings, data, { ...asked, easeFor });
      expect(read()).toEqual(vectors);
      expect(graded.map((s) => s.card.id)).toEqual(served.map((s) => s.card.id));
      expect(graded).toHaveLength(candidates.length);
      expect(graded.find((s) => s.card.id === 3)?.pairedWith).toEqual([1]);
      spy.mockClear();
      suggestedAdds(deck, visible, set, settings, data, { ...asked, easeFor, repair: true });
      const pair = names.indexOf('pair affinity');
      expect(read()[0]![pair]).toBeGreaterThan(vectors[0]![pair]!);
    } finally {
      spy.mockClear();
    }
  },
);

const baseNames = [...LEARNED_ADD_FEATURES_V2];
const base: LearnedRanker = {
  version: 2,
  features: baseNames,
  weights: baseNames.map(() => 0),
  mean: baseNames.map(() => 0),
  scale: baseNames.map(() => 1),
  calibration: learned.calibration,
  params: learned.params,
  fittedOn: 'synthetic baseline',
};
const enabled = { scoring: { ...scoring, learned: base }, ease: { ...ease, enabled: true }, deckLearned: learned };
const packed = {
  format: 1,
  colour: false,
  card_ids: Array.from(model.items),
  rows: [...packedEaseRows(model, visible, ease.links)].map(([id, row]) => [id, Buffer.from(row).toString('base64')]),
};
it.each([
  { name: 'malformed row', payload: { ...packed, rows: [[1, '!']] }, override: {} },
  {
    name: 'model card with no stored row',
    payload: { ...packed, rows: packed.rows.map((r) => (r[0] === 1 ? [1, null] : r)) },
    override: {},
  },
  { name: 'missing EASE field', payload: undefined, override: {} },
  { name: 'link count mismatch', payload: packed, override: { links: 25 } },
  { name: 'neutral mismatch', payload: packed, override: { neutralQuantile: 0.5 } },
])('uses v2 and opens one recs.ease ticket for $name', ({ payload, override }) => {
  for (const step of ['add', 'fix', 'swap'] as const) {
    vi.mocked(logError).mockClear();
    const result = selectDeckScoring({ ...enabled, ease: { ...enabled.ease, ...override } }, step, payload, visible);
    expect(result.scoring.learned).toBe(base);
    expect(result.easeFor).toBeUndefined();
    expect(logError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ area: 'recs.ease', context: { step } }));
  }
});

it('scores from the server-clamped deck without a ticket when cards past the clamp have no row', () => {
  vi.mocked(logError).mockClear();
  // The server clamps the deck to `serving_limits.deckCards`; here it kept card 10 and dropped card 1.
  const clamped = { ...packed, rows: packed.rows.filter((r) => r[0] === 10) };
  const app = selectDeckScoring(enabled, 'add', clamped, visible).easeFor!(candidates);
  const onlyKept = evalEaseContext(
    { model, colour: false, copies: neighbourIndex(training) },
    [10],
    candidates,
    ease.links,
    ease.neutralQuantile,
    [],
  );
  expect(candidates.map((id) => app.input(id))).toEqual(candidates.map((id) => onlyKept.input(id)));
  expect(logError).not.toHaveBeenCalled();
});

it('reports a missing deck row only when enabled', () => {
  vi.mocked(logError).mockClear();
  const result = selectDeckScoring({ ...enabled, deckLearned: undefined }, 'add', packed, visible);
  expect(result.scoring.learned).toBe(base);
  expect(logError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ area: 'recs.ease' }));
});

it('keeps v2 Add and the Swap and Fix blends when disabled or absent', () => {
  vi.mocked(logError).mockClear();
  for (const config of [undefined, { ...ease, enabled: false }]) {
    for (const step of ['add', 'swap', 'fix'] as const) {
      const result = selectDeckScoring({ ...enabled, ease: config }, step, undefined, visible);
      expect(result.scoring.learned).toBe(step === 'add' ? base : null);
      expect(result.easeFor).toBeUndefined();
    }
  }
  expect(logError).not.toHaveBeenCalled();
});

it('keeps explicit zeroes for a valid lookup with no model', () => {
  vi.mocked(logError).mockClear();
  expect(selectDeckScoring(enabled, 'add', null, visible).easeFor?.(candidates).input(2)).toEqual({ own: 0, colour: 0 });
  expect(logError).not.toHaveBeenCalled();
});

it('omits the outgoing Swap target from EASE while preserving the remaining deck', () => {
  const target = 1;
  const selected = selectDeckScoring(enabled, 'swap', packed, visible, target);
  const remaining = evalEaseContext(
    { model, colour: false, copies: neighbourIndex(training) },
    [10],
    candidates,
    ease.links,
    ease.neutralQuantile,
    [],
  );
  const full = selectDeckScoring(enabled, 'add', packed, visible).easeFor!(candidates);
  const expected = candidates.map((id) => remaining.input(id));
  expect(candidates.map((id) => full.input(id))).not.toEqual(expected);
  const reads = vi.fn<typeof remaining.input>();
  const result = rankSwaps(
    {
      target: cards.get(target)!,
      corpus,
      candidates: candidates.map((cardId) => ({
        cardId,
        card: cards.get(cardId)!,
        tagSimilarity: 1,
        stapleScore: 0,
        functionalTwin: false,
        matchedTags: [],
        rates: rates(cardId),
      })),
    },
    {
      context: contextFor(deck, visible, asked.bracket),
      limit: candidates.length,
      ownedBoost: 0,
      scoring: selected.scoring,
      learned: selected.scoring.learned,
      month: deck.month,
      easeFor: (ids) => {
        const actual = selected.easeFor!(ids);
        reads.mockImplementation(actual.input);
        return { input: reads };
      },
    },
  );
  expect(result.suggestions).toHaveLength(candidates.length);
  expect(reads.mock.results.map((r) => r.value)).toEqual(expected);
});
