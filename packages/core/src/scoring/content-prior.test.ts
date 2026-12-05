import { describe, expect, it } from 'vitest';
import { shrunkInclusion } from './corpus';
import { seededRandom } from './evaluate';
import {
  betaBinomialLogLikelihood,
  colourBaseline,
  contentPrior,
  empiricalBayesAlpha,
  fitBinomialLogit,
  fitContentPrior,
  fitLevel2Slope,
  identityBaselines,
  logGamma,
  logit,
  sigmoid,
  twoLevelPrior,
  type BinomialRow,
} from './content-prior';

/** Fits on expected (fractional) counts recover their coefficients up to Newton's own convergence. */
const EXACT_TOLERANCE = 1e-6;
/** Fits on sampled counts: 2,000 rows of 200 decks pin each coefficient to a few hundredths. */
const SAMPLED_TOLERANCE = 0.1;

const binomial = (n: number, p: number, random: () => number) => {
  let k = 0;
  for (let i = 0; i < n; i++) if (random() < p) k++;
  return k;
};
/** Gamma(k, 1) for a whole k: a sum of k exponentials. */
const gammaWhole = (k: number, random: () => number) => {
  let s = 0;
  for (let i = 0; i < k; i++) s -= Math.log(1 - random());
  return s;
};

describe('logGamma', () => {
  it('matches log((n − 1)!) and Γ(½) = √π', () => {
    expect(logGamma(1)).toBeCloseTo(0, 12);
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 12);
    expect(logGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 12);
    let logFactorial = 0;
    for (let i = 2; i < 200; i++) logFactorial += Math.log(i);
    expect(logGamma(200)).toBeCloseTo(logFactorial, 8);
  });
});

describe('logit and sigmoid', () => {
  it('invert each other and floor rates of 0 and 1', () => {
    expect(sigmoid(logit(0.3))).toBeCloseTo(0.3, 12);
    expect(Number.isFinite(logit(0))).toBe(true);
    expect(Number.isFinite(logit(1))).toBe(true);
  });
});

describe('fitBinomialLogit', () => {
  it('recovers coefficients and an offset from expected counts', () => {
    const random = seededRandom(5);
    const rows = Array.from({ length: 300 }, () => {
      const x = random() * 4 - 2;
      const offset = random() - 0.5;
      const decks = 100;
      return { decksWith: decks * sigmoid(-1 + 0.7 * x + offset), decks, features: [1, x], offset };
    });
    const fit = fitBinomialLogit(rows, 2, { ridge: 0 });
    expect(fit.weights[0]).toBeCloseTo(-1, 6);
    expect(fit.weights[1]).toBeCloseTo(0.7, 6);
  });

  it('ignores rows with no decks', () => {
    const rows = [
      { decksWith: 30, decks: 100, features: [1] },
      { decksWith: 0, decks: 0, features: [1] },
    ];
    expect(sigmoid(fitBinomialLogit(rows, 1, { ridge: 0 }).weights[0] ?? 0)).toBeCloseTo(0.3, 9);
  });
});

describe('fitContentPrior', () => {
  const truth = { a: -2, b: 0.8, c: 0.5 };
  const row = (shortfall: number, baseline: number, decks: number, decksWith: number) => ({ shortfall, baseline, decks, decksWith });

  it('recovers a, b and c exactly from expected counts', () => {
    const random = seededRandom(9);
    const rows = Array.from({ length: 500 }, () => {
      const s = random() * 4 - 2;
      const bl = 0.01 + random() * 0.3;
      return row(s, bl, 200, 200 * sigmoid(truth.a + truth.b * s + truth.c * logit(bl)));
    });
    const fit = fitContentPrior(rows);
    expect(Math.abs(fit.a - truth.a)).toBeLessThan(EXACT_TOLERANCE);
    expect(Math.abs(fit.b - truth.b)).toBeLessThan(EXACT_TOLERANCE);
    expect(Math.abs(fit.c - truth.c)).toBeLessThan(EXACT_TOLERANCE);
    expect(contentPrior(fit, 1, 0.1)).toBeCloseTo(sigmoid(truth.a + truth.b + truth.c * logit(0.1)), 6);
  });

  it('recovers them from sampled counts', () => {
    const random = seededRandom(13);
    const rows = Array.from({ length: 2000 }, () => {
      const s = random() * 4 - 2;
      const bl = 0.01 + random() * 0.3;
      return row(s, bl, 200, binomial(200, sigmoid(truth.a + truth.b * s + truth.c * logit(bl)), random));
    });
    const fit = fitContentPrior(rows);
    expect(Math.abs(fit.a - truth.a)).toBeLessThan(SAMPLED_TOLERANCE);
    expect(Math.abs(fit.b - truth.b)).toBeLessThan(SAMPLED_TOLERANCE);
    expect(Math.abs(fit.c - truth.c)).toBeLessThan(SAMPLED_TOLERANCE);
  });
});

describe('identityBaselines and colourBaseline', () => {
  it("averages each identity's cards, and an identity with none takes the overall average", () => {
    const baselines = identityBaselines([
      { identity: 1, baseline: 0.1 },
      { identity: 1, baseline: 0.3 },
      { identity: 2, baseline: 0.5 },
    ]);
    expect(colourBaseline(baselines, 1)).toBeCloseTo(0.2, 12);
    expect(colourBaseline(baselines, 2)).toBeCloseTo(0.5, 12);
    expect(colourBaseline(baselines, 7)).toBeCloseTo(0.3, 12);
  });
});

describe('empiricalBayesAlpha', () => {
  it('equals the closed form for one row and one deck', () => {
    // One deck that runs the card: the marginal likelihood is the prior mean p, whatever α is.
    expect(betaBinomialLogLikelihood([{ decksWith: 1, decks: 1 }], () => 0.2, 7)).toBeCloseTo(Math.log(0.2), 12);
  });

  it('is large when rates match their priors and small when they spread', () => {
    const decks = 500;
    const homogeneous: BinomialRow[] = Array.from({ length: 200 }, () => ({ decksWith: decks * 0.2, decks }));
    const dispersed: BinomialRow[] = Array.from({ length: 200 }, (_, i) => ({ decksWith: decks * (i % 2 === 0 ? 0.02 : 0.38), decks }));
    const high = empiricalBayesAlpha(homogeneous, () => 0.2);
    const low = empiricalBayesAlpha(dispersed, () => 0.2);
    expect(high).toBeGreaterThan(1e4);
    expect(low).toBeLessThan(20);
  });

  it('recovers the α that rates were drawn with, per-row priors included', () => {
    const random = seededRandom(21);
    const alpha = 10;
    const rows = Array.from({ length: 3000 }, (_, i) => {
      // Priors 0.2 and 0.4 give whole Beta shapes (2, 8) and (4, 6) at α = 10.
      const prior = i % 2 === 0 ? 0.2 : 0.4;
      const g1 = gammaWhole(alpha * prior, random);
      const rate = g1 / (g1 + gammaWhole(alpha * (1 - prior), random));
      return { decksWith: binomial(300, rate, random), decks: 300, prior };
    });
    const fitted = empiricalBayesAlpha(rows, (r) => r.prior);
    expect(fitted).toBeGreaterThan(alpha * 0.8);
    expect(fitted).toBeLessThan(alpha * 1.25);
  });
});

describe('twoLevelPrior', () => {
  const content = { a: -2, b: 0.8, c: 0.5 };
  const none = { decksWith: 0, decks: 0 };

  it('is p_content on day 0 under every level-2 slope', () => {
    const base = { content, baseline: 0.1, shortfall: 1.5, meanShortfall: 0.5, global: none, commander: none, alpha1: 30, alpha2: 20 };
    const p = contentPrior(content, 1.5, 0.1);
    expect(twoLevelPrior({ ...base, level2Slope: content.b }).rate).toBeCloseTo(p, 12);
    expect(twoLevelPrior({ ...base, level2Slope: content.b }).pContent).toBeCloseTo(p, 12);
    // Plain global rate: the commander's need no longer moves it off the card's average.
    expect(twoLevelPrior({ ...base, level2Slope: 0 }).rate).toBeCloseTo(contentPrior(content, 0.5, 0.1), 12);
  });

  it('shrinks the global rate toward the content prior, then the commander rate toward the global level', () => {
    const input = {
      content,
      baseline: 0.1,
      shortfall: 0.5,
      meanShortfall: 0.5,
      global: { decksWith: 300, decks: 1000 },
      commander: { decksWith: 4, decks: 10 },
      alpha1: 30,
      alpha2: 20,
      level2Slope: content.b,
    };
    const out = twoLevelPrior(input);
    const globalPrior = contentPrior(content, 0.5, 0.1);
    expect(out.globalPrior).toBeCloseTo(globalPrior, 12);
    expect(out.global).toBeCloseTo(shrunkInclusion(300, 1000, globalPrior, 30), 12);
    // Shortfall at the card's mean: level 2's prior is the global level itself.
    expect(out.level2Prior).toBeCloseTo(out.global, 12);
    expect(out.rate).toBeCloseTo(shrunkInclusion(4, 10, out.global, 20), 12);
  });

  it("moves level 2's prior with the commander's need, and by the slope given", () => {
    const base = {
      content,
      baseline: 0.1,
      meanShortfall: 0,
      global: { decksWith: 100, decks: 1000 },
      commander: none,
      alpha1: 30,
      alpha2: 20,
    };
    const needy = twoLevelPrior({ ...base, shortfall: 2, level2Slope: 0.8 });
    const free = twoLevelPrior({ ...base, shortfall: 2, level2Slope: 0.3 });
    expect(needy.level2Prior).toBeGreaterThan(free.level2Prior);
    expect(free.level2Prior).toBeGreaterThan(needy.global);
    expect(logit(free.level2Prior) - logit(free.global)).toBeCloseTo(0.6, 12);
  });
});

describe('fitLevel2Slope', () => {
  it('recovers a slope on top of the global level', () => {
    const random = seededRandom(17);
    const rows = Array.from({ length: 400 }, () => {
      const global = 0.02 + random() * 0.3;
      const shortfall = random() * 4 - 2;
      const meanShortfall = random() - 0.5;
      const decks = 150;
      return { global, shortfall, meanShortfall, decks, decksWith: decks * sigmoid(logit(global) + 0.35 * (shortfall - meanShortfall)) };
    });
    expect(Math.abs(fitLevel2Slope(rows) - 0.35)).toBeLessThan(EXACT_TOLERANCE);
  });
});
