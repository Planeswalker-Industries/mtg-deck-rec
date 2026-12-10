/**
 * Pure pieces of the offline evaluation (T058): a seeded generator, the holdout split,
 * the metrics and the bootstrap. The worker's `eval:holdout` job loads the data and calls these, so everything that
 * decides a gate result is tested here.
 */

/** A 32-bit generator's outputs, divided by this, fall in [0, 1). */
const UINT32_RANGE = 2 ** 32;
/** FNV-1a's 32-bit offset basis and prime. */
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
/** The two tails a 95% interval leaves out. */
const LOWER_QUANTILE = 0.025;
const UPPER_QUANTILE = 0.975;

/** mulberry32: a small seeded generator, so every sample can be drawn again. Its shifts and constants are the published ones. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / UINT32_RANGE;
  };
}

/** FNV-1a over a string, in [0, 1): where a deck falls in the split, the same on every run with the same seed. */
export function stableUnit(text: string): number {
  let h = FNV_OFFSET;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME) >>> 0;
  }
  return h / UINT32_RANGE;
}

/** Whether a deck is held out: its id hashed with the seed, against the held-out share. */
export function isHeldOut(deckId: string, seed: number, share: number): boolean {
  return stableUnit(`${seed}:${deckId}`) < share;
}

/** `count` distinct items drawn without replacement, in draw order (all of them when there are fewer). */
export function sample<T>(items: readonly T[], count: number, random: () => number): T[] {
  const pool = [...items];
  const out: T[] = [];
  while (out.length < count && pool.length > 0) {
    const i = Math.floor(random() * pool.length);
    out.push(pool[i] as T);
    pool[i] = pool[pool.length - 1] as T;
    pool.pop();
  }
  return out;
}

/**
 * `count` distinct items drawn without replacement, each draw weighted by `weight` (popular cards more often). Items
 * with no weight are never drawn.
 */
export function weightedSample<T>(items: readonly T[], weight: (item: T) => number, count: number, random: () => number): T[] {
  const pool = items.map((item) => ({ item, w: Math.max(0, weight(item)) })).filter((e) => e.w > 0);
  let total = pool.reduce((sum, e) => sum + e.w, 0);
  const out: T[] = [];
  while (out.length < count && pool.length > 0 && total > 0) {
    let r = random() * total;
    let i = 0;
    for (; i < pool.length - 1; i++) {
      r -= pool[i]?.w ?? 0;
      if (r < 0) break;
    }
    const [picked] = pool.splice(i, 1);
    if (!picked) break;
    out.push(picked.item);
    total -= picked.w;
  }
  return out;
}

/** Weighted draws from one list, many times over, each time leaving some of its items out. */
export interface WeightedSampler<T> {
  /** `count` distinct items not in `excluded`, drawn as `weightedSample` draws them from the list without those. */
  draw(excluded: Iterable<T>, count: number, random: () => number): T[];
}

/**
 * `weightedSample` for a list that is drawn from again and again (the evaluation draws from the same few thousand
 * cards for every held-out deck). The weights sit in a prefix-sum tree, so a draw costs a few steps where
 * `weightedSample` walks and splices the whole list. `items` are distinct. With whole-number weights (deck counts) the
 * sums are exact and every draw is the one `weightedSample` makes from the same generator.
 */
export function weightedSampler<T>(items: readonly T[], weight: (item: T) => number): WeightedSampler<T> {
  const kept: T[] = [];
  const weights: number[] = [];
  for (const item of items) {
    const w = Math.max(0, weight(item));
    if (w > 0) {
      kept.push(item);
      weights.push(w);
    }
  }
  const n = kept.length;
  const position = new Map(kept.map((item, i) => [item, i]));
  // A Fenwick tree, 1-based: tree[p] holds the weights of the (p & -p) items ending at p.
  const tree = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) tree[i + 1] = weights[i] as number;
  for (let p = 1; p <= n; p++) {
    const parent = p + (p & -p);
    if (parent <= n) tree[parent] = (tree[parent] as number) + (tree[p] as number);
  }
  const total = weights.reduce((sum, w) => sum + w, 0);
  let topStep = 1;
  while (topStep * 2 <= n) topStep *= 2;

  return {
    draw(excluded, count, random) {
      const sums = tree.slice();
      const gone = new Uint8Array(n);
      let remaining = total;
      let left = n;
      const remove = (i: number) => {
        const w = weights[i] as number;
        for (let p = i + 1; p <= n; p += p & -p) sums[p] = (sums[p] as number) - w;
        gone[i] = 1;
        remaining -= w;
        left--;
      };
      for (const item of excluded) {
        const i = position.get(item);
        if (i !== undefined && gone[i] === 0) remove(i);
      }
      const out: T[] = [];
      while (out.length < count && left > 0 && remaining > 0) {
        // The first item whose running weight passes r: the most leading items whose weights sum to r or less.
        let r = random() * remaining;
        let i = 0;
        for (let step = topStep; step > 0; step >>= 1) {
          const next = i + step;
          if (next <= n && (sums[next] as number) <= r) {
            i = next;
            r -= sums[next] as number;
          }
        }
        // Past the end only when rounding left r at the whole weight: the last item still in, as weightedSample takes.
        if (i >= n) for (i = n - 1; i > 0 && gone[i] === 1; i--);
        out.push(kept[i] as T);
        remove(i);
      }
      return out;
    },
  };
}

/** Share of the hidden cards found among the first `k` suggestions. */
export function recallAt(ranked: readonly number[], hidden: ReadonlySet<number>, k: number): number {
  if (hidden.size === 0) return 0;
  return ranked.slice(0, k).filter((id) => hidden.has(id)).length / hidden.size;
}

/** Share of the first `k` suggestions that are planted cards. */
export function precisionAt(ranked: readonly number[], planted: ReadonlySet<number>, k: number): number {
  if (k <= 0) return 0;
  return ranked.slice(0, k).filter((id) => planted.has(id)).length / k;
}

/** Which size bucket a commander's training deck count falls in: '50+', '10-49', 'under 10' for edges [50, 10]. */
export function sizeBucket(trainingDecks: number, [high, low]: readonly [number, number]): string {
  if (trainingDecks >= high) return `${high}+`;
  if (trainingDecks >= low) return `${low}-${high - 1}`;
  return `under ${low}`;
}

const mean = (xs: readonly number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)));
  return sorted[i] ?? 0;
}

export interface Interval {
  mean: number;
  low: number;
  high: number;
  /** Half the 95% interval's width. */
  halfWidth: number;
}

/** A mean and its 95% bootstrap interval over `values` (one per commander), resampled `resamples` times. */
export function bootstrapMean(values: readonly number[], resamples: number, seed: number): Interval {
  const random = seededRandom(seed);
  const means: number[] = [];
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += values[Math.floor(random() * values.length)] ?? 0;
    means.push(values.length === 0 ? 0 : sum / values.length);
  }
  means.sort((a, b) => a - b);
  const low = quantile(means, LOWER_QUANTILE);
  const high = quantile(means, UPPER_QUANTILE);
  return { mean: mean(values), low, high, halfWidth: (high - low) / 2 };
}

/**
 * The mean paired difference (candidate − baseline) over commanders and its 95% bootstrap interval: the same commanders
 * resampled together, so the interval reflects the change rather than which commanders happened to be drawn.
 */
export function bootstrapDifference(baseline: readonly number[], candidate: readonly number[], resamples: number, seed: number): Interval {
  if (baseline.length !== candidate.length) throw new Error('paired samples need the same commanders');
  return bootstrapMean(
    baseline.map((b, i) => (candidate[i] ?? 0) - b),
    resamples,
    seed,
  );
}

export interface GateInput {
  /** Per commander, the same order in both. */
  baselineRecall: readonly number[];
  candidateRecall: readonly number[];
  /** Per bucket: the baseline's mean and interval, and the candidate's mean. */
  buckets: readonly { bucket: string; baseline: Interval; candidateMean: number }[];
  /**
   * Per commander with a hidden card that isn't a staple, its recall over those cards alone; the same commanders in the
   * same order in both.
   */
  baselineDeepRecall: readonly number[];
  candidateDeepRecall: readonly number[];
  resamples: number;
  seed: number;
  /** Fewer commanders than this fail the gate: too few to judge. */
  minCommanders: number;
  /**
   * How overall recall is judged. `rise` (the default): its paired interval lies wholly above zero. `no-harm`: the
   * interval's top reaches zero or above, so the candidate isn't clearly worse (for a change made to fix a fault, not
   * to find more cards). Buckets and non-staple recall are checked the same way in both.
   */
  bar?: GateBar;
}

export type GateBar = 'rise' | 'no-harm';

export interface GateResult {
  pass: boolean;
  difference: Interval;
  checks: { name: string; pass: boolean; detail: string }[];
}

const pct = (n: number) => `${(n * 100).toFixed(2)}%`;

/**
 * The evaluation's gate: overall recall@k rises with a 95% interval above zero, no bucket falls by more than its own
 * interval's half-width, and recall over the hidden cards that aren't staples doesn't fall (its paired difference's
 * interval reaches zero or above). Staples are fair suggestions when a deck lacks them, so more of them among the hits
 * fails nothing; finding fewer of the rest does (owner, 2026-12-02). The regression fixtures are the fourth check, run
 * separately (`yarn workspace @mtg/web regress`).
 */
export function evaluateGate(input: GateInput): GateResult {
  const difference = bootstrapDifference(input.baselineRecall, input.candidateRecall, input.resamples, input.seed);
  const deep = bootstrapDifference(input.baselineDeepRecall, input.candidateDeepRecall, input.resamples, input.seed);
  const noHarm = input.bar === 'no-harm';
  const checks: GateResult['checks'] = [
    {
      name: 'enough commanders',
      pass: input.baselineRecall.length >= input.minCommanders,
      detail: `${input.baselineRecall.length} held-out commanders (at least ${input.minCommanders})`,
    },
    {
      name: noHarm ? 'recall holds' : 'recall rises',
      pass: noHarm ? difference.high >= 0 : difference.low > 0,
      detail: `${pct(difference.mean)} (95% interval ${pct(difference.low)} to ${pct(difference.high)})`,
    },
    ...input.buckets.map((b) => ({
      name: `bucket ${b.bucket} holds`,
      pass: b.candidateMean >= b.baseline.mean - b.baseline.halfWidth,
      detail: `${pct(b.baseline.mean)} → ${pct(b.candidateMean)} (allowed down to ${pct(b.baseline.mean - b.baseline.halfWidth)})`,
    })),
    {
      name: 'non-staple recall holds',
      pass: deep.high >= 0,
      detail: `${pct(deep.mean)} (95% interval ${pct(deep.low)} to ${pct(deep.high)}) over ${input.baselineDeepRecall.length} commanders`,
    },
  ];
  return { pass: checks.every((c) => c.pass), difference, checks };
}
