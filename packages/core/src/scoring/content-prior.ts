/**
 * The content prior and its two-level shrinkage (T119 step 1b, design "The content prior"): what a card's play rate
 * under a commander should be before (or while) decks show it.
 *
 * - p_content = σ(a + b·Δshortfall_cmdr + c·logit(colour baseline)), a binomial logistic on base decks.
 * - Level 1: the card's global rate since release shrinks toward the content prior (α₁).
 * - Level 2: the commander's rate shrinks toward the global level moved by this commander's need (α₂).
 * - Both αs by beta-binomial marginal likelihood, never by hand.
 *
 * The commander's need enters centred on the card's own mean over commanders (`meanShortfall`): level 1 is the card's
 * rate across every commander, so its prior reads the card's mean need, and level 2 adds only how far this commander's
 * need sits from that mean. On day 0 the two levels then multiply back to p_content exactly, instead of counting the
 * need twice. Passing `meanShortfall` 0 gives the design's literal form.
 */
import { shrunkInclusion } from './corpus';
import { solveSymmetric } from './learned';

/** A rate of 0 or 1 has no logit: rates are kept a millionth inside (0, 1), below what any deck count resolves. */
export const RATE_FLOOR = 1e-6;
/** Keeps Newton's matrix invertible when a column is constant in the rows (no shortfall yet), too small to move a fit. */
const DEFAULT_RIDGE = 1e-9;
/** Newton on three weights converges in under ten steps; 100 is only a guard. */
const DEFAULT_MAX_ITERATIONS = 100;
/** Stop once a step gains less than this share of the log-likelihood. */
const DEFAULT_TOLERANCE = 1e-14;
/** A Newton step halved 30 times is a billionth of itself: past that the fit has converged or can't move. */
const MAX_STEP_HALVINGS = 30;
/** α's search range: 0.01 decks of prior (no shrinkage) to ten million (the prior alone, at any deck count we hold). */
const ALPHA_MIN = 1e-2;
const ALPHA_MAX = 1e7;
/** Golden-section search on log α stops when the bracket is this narrow: α to a millionth of itself. */
const LOG_ALPHA_TOLERANCE = 1e-6;
/** The golden ratio's conjugate, (√5 − 1) / 2: each golden-section step keeps this share of the bracket. */
const GOLDEN = (Math.sqrt(5) - 1) / 2;

/** Lanczos approximation, g = 7, nine terms: log Γ to about 15 digits for x > 0 (the published coefficients). */
const LANCZOS_G = 7;
const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];
const HALF_LOG_TWO_PI = 0.5 * Math.log(2 * Math.PI);

/** log Γ(x) for x > 0, with the reflection formula below ½. */
export function logGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - logGamma(1 - x);
  const z = x - 1;
  let sum = LANCZOS[0] ?? 1;
  for (let i = 1; i < LANCZOS.length; i++) sum += (LANCZOS[i] ?? 0) / (z + i);
  const t = z + LANCZOS_G + 0.5;
  return HALF_LOG_TWO_PI + (z + 0.5) * Math.log(t) - t + Math.log(sum);
}

const clampRate = (p: number) => Math.min(1 - RATE_FLOOR, Math.max(RATE_FLOOR, p));
export const logit = (p: number): number => {
  const q = clampRate(p);
  return Math.log(q / (1 - q));
};
export const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));
/** log(1 + eˣ) without overflow. */
const softplus = (x: number) => (x > 0 ? x + Math.log1p(Math.exp(-x)) : Math.log1p(Math.exp(x)));

/** Decks running the card out of the decks that could have. */
export interface BinomialRow {
  decksWith: number;
  decks: number;
}

export interface LogisticRow extends BinomialRow {
  features: readonly number[];
  /** A fixed term added to the linear predictor (a known logit), 0 when absent. */
  offset?: number;
}

export interface BinomialLogitOptions {
  ridge?: number;
  maxIterations?: number;
  tolerance?: number;
}

export interface BinomialLogitFit {
  weights: Float64Array;
  logLikelihood: number;
  iterations: number;
}

/** Penalised binomial log-likelihood (constants dropped) and, when asked, its gradient and negative Hessian. */
function binomialEvaluate(rows: readonly LogisticRow[], dims: number, w: Float64Array, ridge: number, withDerivatives: boolean) {
  let ll = 0;
  const grad = new Float64Array(dims);
  const hess = new Float64Array(dims * dims);
  for (const r of rows) {
    if (r.decks <= 0) continue;
    let eta = r.offset ?? 0;
    for (let j = 0; j < dims; j++) eta += (w[j] ?? 0) * (r.features[j] ?? 0);
    ll += r.decksWith * eta - r.decks * softplus(eta);
    if (!withDerivatives) continue;
    const p = sigmoid(eta);
    const residual = r.decksWith - r.decks * p;
    const weight = r.decks * p * (1 - p);
    for (let j = 0; j < dims; j++) {
      const xj = r.features[j] ?? 0;
      grad[j] = (grad[j] ?? 0) + residual * xj;
      for (let k = 0; k <= j; k++) hess[j * dims + k] = (hess[j * dims + k] ?? 0) + weight * xj * (r.features[k] ?? 0);
    }
  }
  let penalty = 0;
  for (let j = 0; j < dims; j++) penalty += (w[j] ?? 0) ** 2;
  ll -= (ridge / 2) * penalty;
  if (withDerivatives) {
    for (let j = 0; j < dims; j++) {
      grad[j] = (grad[j] ?? 0) - ridge * (w[j] ?? 0);
      hess[j * dims + j] = (hess[j * dims + j] ?? 0) + ridge;
      for (let k = 0; k < j; k++) hess[k * dims + j] = hess[j * dims + k] ?? 0;
    }
  }
  return { ll, grad, hess };
}

/**
 * Binomial logistic regression, logit(p) = offset + w·x, by Newton's method with step halving from zero weights (the
 * numerics of `fitConditionalLogit`, for counts instead of choice sets). Rows with no decks carry no evidence.
 */
export function fitBinomialLogit(rows: readonly LogisticRow[], dims: number, options: BinomialLogitOptions = {}): BinomialLogitFit {
  const ridge = options.ridge ?? DEFAULT_RIDGE;
  const maxIterations = options.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  let w: Float64Array = new Float64Array(dims);
  let current = binomialEvaluate(rows, dims, w, ridge, true);
  let iterations = 0;
  for (; iterations < maxIterations; iterations++) {
    const step = solveSymmetric(current.hess, current.grad, dims);
    let t = 1;
    let accepted: Float64Array | null = null;
    let gain = 0;
    for (let h = 0; h <= MAX_STEP_HALVINGS; h++) {
      const candidate = w.map((v, j) => v + t * (step[j] ?? 0));
      const trial = binomialEvaluate(rows, dims, candidate, ridge, false);
      if (trial.ll >= current.ll) {
        accepted = candidate;
        gain = trial.ll - current.ll;
        break;
      }
      t /= 2;
    }
    if (!accepted) break;
    w = accepted;
    current = binomialEvaluate(rows, dims, w, ridge, true);
    if (gain <= tolerance * Math.max(1, Math.abs(current.ll))) {
      iterations++;
      break;
    }
  }
  return { weights: w, logLikelihood: current.ll, iterations };
}

/** One commander–card training row: the card's base decks under that commander, its need there, its colour baseline. */
export interface ContentPriorRow extends BinomialRow {
  /** Δshortfall_cmdr: the card's Δshortfall against the commander's mean base deck. */
  shortfall: number;
  /** The colour baseline the card is scored with (`colourBaseline`: the same on day 0 and in training). */
  baseline: number;
}

export interface ContentPriorFit {
  a: number;
  b: number;
  c: number;
}

/** p_content's three weights from base-deck rows. */
export function fitContentPrior(rows: readonly ContentPriorRow[], options?: BinomialLogitOptions): ContentPriorFit {
  const fit = fitBinomialLogit(
    rows.map((r) => ({ decksWith: r.decksWith, decks: r.decks, features: [1, r.shortfall, logit(r.baseline)] })),
    3,
    options,
  );
  return { a: fit.weights[0] ?? 0, b: fit.weights[1] ?? 0, c: fit.weights[2] ?? 0 };
}

/** p_content for a card with this need under a commander and this colour baseline. */
export function contentPrior({ a, b, c }: ContentPriorFit, shortfall: number, baseline: number): number {
  return sigmoid(a + b * shortfall + c * logit(baseline));
}

export interface IdentityBaselines {
  byIdentity: ReadonlyMap<number, number>;
  overall: number;
}

/**
 * Each colour identity's mean colour baseline over the cards given (base-deck rates). A day-0 card has no baseline of
 * its own, so it takes its identity's mean; training rows take the same mean, so p_content's c is learned on the input
 * it is read with.
 */
export function identityBaselines(cards: readonly { identity: number; baseline: number }[]): IdentityBaselines {
  const sums = new Map<number, { total: number; count: number }>();
  let total = 0;
  for (const { identity, baseline } of cards) {
    const s = sums.get(identity) ?? { total: 0, count: 0 };
    s.total += baseline;
    s.count += 1;
    sums.set(identity, s);
    total += baseline;
  }
  const byIdentity = new Map([...sums].map(([identity, s]) => [identity, s.total / s.count] as const));
  return { byIdentity, overall: cards.length === 0 ? 0 : total / cards.length };
}

/** A card's colour baseline: its identity's mean, or the overall mean for an identity with no cards. */
export function colourBaseline(baselines: IdentityBaselines, identity: number): number {
  return baselines.byIdentity.get(identity) ?? baselines.overall;
}

/**
 * Beta-binomial marginal log-likelihood of the rows under Beta(α·p, α·(1 − p)) priors, p per row (binomial
 * coefficients dropped: they don't depend on α).
 */
export function betaBinomialLogLikelihood<R extends BinomialRow>(rows: readonly R[], prior: (row: R) => number, alpha: number): number {
  let ll = 0;
  for (const r of rows) {
    if (r.decks <= 0) continue;
    const p = clampRate(prior(r));
    const a = alpha * p;
    const b = alpha * (1 - p);
    ll += logGamma(r.decksWith + a) + logGamma(r.decks - r.decksWith + b) - logGamma(r.decks + alpha);
    ll -= logGamma(a) + logGamma(b) - logGamma(alpha);
  }
  return ll;
}

/**
 * α for one shrinkage level by empirical Bayes: the α that maximises the beta-binomial marginal likelihood, by
 * golden-section search on log α. Rates that sit on their priors give a large α (trust the prior); rates that spread
 * give a small one (trust the decks).
 */
export function empiricalBayesAlpha<R extends BinomialRow>(rows: readonly R[], prior: (row: R) => number): number {
  const f = (logAlpha: number) => betaBinomialLogLikelihood(rows, prior, Math.exp(logAlpha));
  let lo = Math.log(ALPHA_MIN);
  let hi = Math.log(ALPHA_MAX);
  let x1 = hi - GOLDEN * (hi - lo);
  let x2 = lo + GOLDEN * (hi - lo);
  let f1 = f(x1);
  let f2 = f(x2);
  while (hi - lo > LOG_ALPHA_TOLERANCE) {
    if (f1 < f2) {
      lo = x1;
      x1 = x2;
      f1 = f2;
      x2 = lo + GOLDEN * (hi - lo);
      f2 = f(x2);
    } else {
      hi = x2;
      x2 = x1;
      f2 = f1;
      x1 = hi - GOLDEN * (hi - lo);
      f1 = f(x1);
    }
  }
  return Math.exp((lo + hi) / 2);
}

/** One commander–card row for level 2's free slope: its decks, its shrunk global level and its need. */
export interface Level2Row extends BinomialRow {
  global: number;
  shortfall: number;
  meanShortfall: number;
}

/** b₂, level 2's own slope: logit(p) = logit(global) + b₂·(shortfall − mean shortfall), fitted on base decks. */
export function fitLevel2Slope(rows: readonly Level2Row[], options?: BinomialLogitOptions): number {
  const fit = fitBinomialLogit(
    rows.map((r) => ({ decksWith: r.decksWith, decks: r.decks, features: [r.shortfall - r.meanShortfall], offset: logit(r.global) })),
    1,
    options,
  );
  return fit.weights[0] ?? 0;
}

export interface TwoLevelInput {
  content: ContentPriorFit;
  /** The card's colour baseline (`colourBaseline`). */
  baseline: number;
  /** Δshortfall_cmdr under this commander. */
  shortfall: number;
  /** The card's mean Δshortfall_cmdr over commanders (deck-weighted); 0 for the design's literal form. */
  meanShortfall: number;
  /** The card's decks since release, among decks whose colours allow it. */
  global: BinomialRow;
  /** The card's decks since release under this commander. */
  commander: BinomialRow;
  alpha1: number;
  alpha2: number;
  /** Level 2's slope on the need: p_content's b (the need term), 0 (the plain global rate) or a fitted b₂ (free slope). */
  level2Slope: number;
}

export interface TwoLevelPrior {
  /** p_content under this commander: the day-0 reading. */
  pContent: number;
  /** Level 1's prior: p_content at the card's mean need. */
  globalPrior: number;
  /** Level 1: the global rate shrunk toward its prior. */
  global: number;
  /** Level 2's prior: the global level moved by this commander's need. */
  level2Prior: number;
  /** Level 2: the commander's rate shrunk toward its prior. */
  rate: number;
}

/** The two-level shrunk commander rate, with each level's value for the ablation arms. */
export function twoLevelPrior(input: TwoLevelInput): TwoLevelPrior {
  const { content, baseline, shortfall, meanShortfall, global, commander, alpha1, alpha2, level2Slope } = input;
  const globalPrior = contentPrior(content, meanShortfall, baseline);
  const globalRate = shrunkInclusion(global.decksWith, global.decks, globalPrior, alpha1);
  const level2Prior = sigmoid(logit(globalRate) + level2Slope * (shortfall - meanShortfall));
  return {
    pContent: contentPrior(content, shortfall, baseline),
    globalPrior,
    global: globalRate,
    level2Prior,
    rate: shrunkInclusion(commander.decksWith, commander.decks, level2Prior, alpha2),
  };
}
