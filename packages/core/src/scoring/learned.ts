/**
 * A learned ranker's weights, fitted from data instead of set by hand: a conditional logit (McFadden 1974), the
 * softmax over one deck's candidates. For each deck, the cards it really runs (hidden from it) should outscore the
 * other candidates; the fit maximises Σ_decks Σ_hidden log softmax(X·w)[hidden]. Only differences between a deck's
 * candidates matter, so anything constant within a deck cancels out, and the weights are the ranking itself: no
 * intercept, no calibration step.
 *
 * Fitted by Newton's method with a small ridge, on features standardised over the fit set: a few dozen weights converge
 * in a handful of steps, with no learning rate to tune.
 */

/**
 * One deck's candidates: `rows` × `stride` features, row-major, and the rows that are the deck's own (hidden) cards. A
 * model may read only some columns (`columns` below), so several models share one matrix.
 */
export interface RankGroup {
  features: Float32Array;
  rows: number;
  positives: readonly number[];
}

/** Per feature, the mean and spread the weights were fitted on. */
export interface FeatureScaler {
  mean: Float64Array;
  scale: Float64Array;
}

export interface LogitFit {
  /** The matrix columns the weights apply to, in order. */
  columns: readonly number[];
  /** Weights on standardised features, one per column. */
  weights: Float64Array;
  scaler: FeatureScaler;
  /** Log-likelihood after each Newton step. */
  logLikelihood: number[];
}

export interface LogitOptions {
  /** L2 penalty on standardised weights: keeps the Hessian invertible when features are collinear. */
  ridge: number;
  maxIterations: number;
  /** Stop once a step improves the log-likelihood by less than this, relative to its size. */
  tolerance: number;
}

const allColumns = (stride: number) => Array.from({ length: stride }, (_, j) => j);

/** Mean and standard deviation of each column over every row of the groups; a constant column gets scale 1. */
export function fitScaler(groups: readonly RankGroup[], stride: number, columns: readonly number[] = allColumns(stride)): FeatureScaler {
  const dims = columns.length;
  const mean = new Float64Array(dims);
  const sq = new Float64Array(dims);
  let n = 0;
  for (const g of groups) {
    for (let r = 0; r < g.rows; r++) {
      const base = r * stride;
      for (let j = 0; j < dims; j++) {
        const x = g.features[base + (columns[j] ?? 0)] ?? 0;
        mean[j] = (mean[j] ?? 0) + x;
        sq[j] = (sq[j] ?? 0) + x * x;
      }
    }
    n += g.rows;
  }
  const scale = new Float64Array(dims);
  for (let j = 0; j < dims; j++) {
    const m = n > 0 ? (mean[j] ?? 0) / n : 0;
    mean[j] = m;
    const variance = n > 0 ? (sq[j] ?? 0) / n - m * m : 0;
    scale[j] = variance > Number.EPSILON ? Math.sqrt(variance) : 1;
  }
  return { mean, scale };
}

/** Linear scores of a matrix's rows (`stride` features each): Σ_j w_j · (x_j − mean_j) / scale_j over the fit's columns. */
export function linearScores(
  features: Float32Array,
  rows: number,
  stride: number,
  fit: Pick<LogitFit, 'weights' | 'scaler' | 'columns'>,
): Float64Array {
  const out = new Float64Array(rows);
  const { weights, scaler, columns } = fit;
  for (let r = 0; r < rows; r++) {
    let s = 0;
    const base = r * stride;
    for (let j = 0; j < columns.length; j++)
      s += ((weights[j] ?? 0) * ((features[base + (columns[j] ?? 0)] ?? 0) - (scaler.mean[j] ?? 0))) / (scaler.scale[j] ?? 1);
    out[r] = s;
  }
  return out;
}

/**
 * The Cholesky factor L of a symmetric positive definite A (d × d, row-major; only its lower triangle is read), with
 * A = L·Lᵀ. Factor once, then solve as many right-hand sides as needed with `choleskySolve`.
 */
export function choleskyFactor(a: ArrayLike<number>, d: number): Float64Array {
  const l = new Float64Array(d * d);
  for (let i = 0; i < d; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = a[i * d + j] ?? 0;
      for (let k = 0; k < j; k++) sum -= (l[i * d + k] ?? 0) * (l[j * d + k] ?? 0);
      if (i === j) {
        if (sum <= 0) throw new Error('solveSymmetric: matrix is not positive definite');
        l[i * d + i] = Math.sqrt(sum);
      } else {
        l[i * d + j] = sum / (l[j * d + j] ?? 1);
      }
    }
  }
  return l;
}

/** Solves A·x = b for a symmetric positive definite A (d × d, row-major) by Cholesky. */
export function solveSymmetric(a: ArrayLike<number>, b: ArrayLike<number>, d: number): Float64Array {
  return choleskySolve(choleskyFactor(a, d), b, d);
}

/** Solves L·Lᵀ·x = b, with L from `choleskyFactor`. */
export function choleskySolve(l: Float64Array, b: ArrayLike<number>, d: number): Float64Array {
  const y = new Float64Array(d);
  for (let i = 0; i < d; i++) {
    let sum = b[i] ?? 0;
    for (let k = 0; k < i; k++) sum -= (l[i * d + k] ?? 0) * (y[k] ?? 0);
    y[i] = sum / (l[i * d + i] ?? 1);
  }
  const x = new Float64Array(d);
  for (let i = d - 1; i >= 0; i--) {
    let sum = y[i] ?? 0;
    for (let k = i + 1; k < d; k++) sum -= (l[k * d + i] ?? 0) * (x[k] ?? 0);
    x[i] = sum / (l[i * d + i] ?? 1);
  }
  return x;
}

/** Standardised copy of a group's chosen columns (single precision: the matrices are large, the weights few). */
function standardised(g: RankGroup, stride: number, columns: readonly number[], scaler: FeatureScaler): Float32Array {
  const dims = columns.length;
  const z = new Float32Array(g.rows * dims);
  for (let r = 0; r < g.rows; r++) {
    for (let j = 0; j < dims; j++)
      z[r * dims + j] = ((g.features[r * stride + (columns[j] ?? 0)] ?? 0) - (scaler.mean[j] ?? 0)) / (scaler.scale[j] ?? 1);
  }
  return z;
}

/** Penalised log-likelihood and, when asked, its gradient and negative Hessian at `w`. */
function evaluate(
  zs: readonly Float32Array[],
  groups: readonly RankGroup[],
  dims: number,
  w: Float64Array,
  ridge: number,
  withDerivatives: boolean,
) {
  let ll = 0;
  const grad = new Float64Array(dims);
  const hess = new Float64Array(dims * dims);
  const mu = new Float64Array(dims);
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi] as RankGroup;
    const z = zs[gi] as Float32Array;
    const m = g.positives.length;
    if (m === 0 || g.rows === 0) continue;
    const s = new Float64Array(g.rows);
    let max = -Infinity;
    for (let r = 0; r < g.rows; r++) {
      let v = 0;
      for (let j = 0; j < dims; j++) v += (w[j] ?? 0) * (z[r * dims + j] ?? 0);
      s[r] = v;
      if (v > max) max = v;
    }
    let total = 0;
    for (let r = 0; r < g.rows; r++) {
      const e = Math.exp((s[r] ?? 0) - max);
      s[r] = e;
      total += e;
    }
    const logTotal = Math.log(total) + max;
    for (const r of g.positives) {
      let v = 0;
      for (let j = 0; j < dims; j++) v += (w[j] ?? 0) * (z[r * dims + j] ?? 0);
      ll += v - logTotal;
    }
    if (!withDerivatives) continue;
    mu.fill(0);
    for (let r = 0; r < g.rows; r++) {
      const p = (s[r] ?? 0) / total;
      if (p === 0) continue;
      const base = r * dims;
      for (let j = 0; j < dims; j++) {
        const pj = p * (z[base + j] ?? 0);
        mu[j] = (mu[j] ?? 0) + pj;
        for (let k = 0; k <= j; k++) hess[j * dims + k] = (hess[j * dims + k] ?? 0) + m * pj * (z[base + k] ?? 0);
      }
    }
    for (const r of g.positives) for (let j = 0; j < dims; j++) grad[j] = (grad[j] ?? 0) + (z[r * dims + j] ?? 0);
    for (let j = 0; j < dims; j++) {
      grad[j] = (grad[j] ?? 0) - m * (mu[j] ?? 0);
      for (let k = 0; k <= j; k++) hess[j * dims + k] = (hess[j * dims + k] ?? 0) - m * (mu[j] ?? 0) * (mu[k] ?? 0);
    }
  }
  let penalty = 0;
  for (let j = 0; j < dims; j++) penalty += (w[j] ?? 0) * (w[j] ?? 0);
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

/** The steps a Newton step may be cut to before the fit stops: halving 20 times leaves a millionth of the step. */
const MAX_STEP_HALVINGS = 20;

/** Fits the conditional logit on the chosen columns by Newton's method with step halving, from zero weights. */
export function fitConditionalLogit(
  groups: readonly RankGroup[],
  stride: number,
  options: LogitOptions,
  columns: readonly number[] = allColumns(stride),
): LogitFit {
  const dims = columns.length;
  const scaler = fitScaler(groups, stride, columns);
  const zs = groups.map((g) => standardised(g, stride, columns, scaler));
  let w = new Float64Array(dims);
  let current = evaluate(zs, groups, dims, w, options.ridge, true);
  const logLikelihood: number[] = [];
  for (let it = 0; it < options.maxIterations; it++) {
    const step = solveSymmetric(current.hess, current.grad, dims);
    let t = 1;
    let next: ReturnType<typeof evaluate> | null = null;
    let candidate = w;
    for (let h = 0; h <= MAX_STEP_HALVINGS; h++) {
      candidate = w.map((v, j) => v + t * (step[j] ?? 0));
      const trial = evaluate(zs, groups, dims, candidate, options.ridge, false);
      if (trial.ll >= current.ll) {
        next = trial;
        break;
      }
      t /= 2;
    }
    if (!next) break;
    const gain = next.ll - current.ll;
    w = candidate;
    current = evaluate(zs, groups, dims, w, options.ridge, true);
    logLikelihood.push(current.ll);
    if (gain <= options.tolerance * Math.max(1, Math.abs(current.ll))) break;
  }
  return { columns, weights: w, scaler, logLikelihood };
}
