import { THEME_TAG_MAX_CARDS, THEME_TAG_MIN_CARDS } from './deck-health';

/**
 * The card grade's new inputs (T131): what a card does, how efficiently it does it against the other cards doing the
 * same job, how many separate jobs it does at once, and its price as a sign of strength. Each is a plain function of the
 * eval's data, so the fit (`eval-grade.ts`, `eval-ranker.ts`) and, once served, the request read the same numbers.
 *
 * A job is a functional Tagger tag held by between `THEME_TAG_MIN_CARDS` and `THEME_TAG_MAX_CARDS` spells: the bounds the
 * deck-health theme check uses, so a tag naming a card or two, and one every card holds, are not jobs. Jeska's Will holds
 * *ritual* and *impulsive draw*; Seething Song holds *ritual* alone.
 */

/** A printing listed at less than a cent reads as a cent: the lowest price a store lists, and log needs a floor. */
export const PRICE_FLOOR_USD = 0.01;

/** What the inputs read of a card. */
export interface GradeCard {
  manaValue: number;
  /** Colour identity bitmask. */
  identity: number;
  legal: boolean;
  isBasicLand: boolean;
  nonland: boolean;
}

/** The functional tags' hierarchy and each card's tags, as the snapshot holds them (parents included). */
export interface TagWorld {
  /** Functional tag ids (uuid), by index. */
  tagIds: readonly string[];
  /** card id → tag indices, parents through the hierarchy included. */
  cardTags: ReadonlyMap<number, readonly number[]>;
  /** Tag uuid → the uuids of its functional ancestors (itself not included). */
  ancestors: Readonly<Record<string, readonly string[]>>;
}

/** Which tags are jobs, and each card's jobs. */
export interface Jobs {
  /** Tag indices that are jobs. */
  isJob: ReadonlySet<number>;
  /** card id → its jobs, a tag dropped when the card also holds a job below it. Absent: no job. */
  cardJobs: ReadonlyMap<number, readonly number[]>;
  /** Tag index → the job tags above it. */
  jobAncestors: ReadonlyMap<number, ReadonlySet<number>>;
  /** Job → the cards that do it. */
  cardsByJob: ReadonlyMap<number, readonly number[]>;
}

/** Which tags are jobs (by how many legal spells hold them) and each card's jobs, most specific only. */
export function findJobs(tags: TagWorld, cards: ReadonlyMap<number, GradeCard>): Jobs {
  const index = new Map(tags.tagIds.map((id, i) => [id, i]));
  const carriers = new Map<number, number>();
  for (const [id, card] of cards) {
    if (!card.legal || card.isBasicLand || !card.nonland) continue;
    for (const t of tags.cardTags.get(id) ?? []) carriers.set(t, (carriers.get(t) ?? 0) + 1);
  }
  const isJob = new Set<number>();
  for (const [t, n] of carriers) if (n >= THEME_TAG_MIN_CARDS && n <= THEME_TAG_MAX_CARDS) isJob.add(t);

  const jobAncestors = new Map<number, Set<number>>();
  for (const t of isJob) {
    const above = new Set<number>();
    for (const uuid of tags.ancestors[tags.tagIds[t] ?? ''] ?? []) {
      const a = index.get(uuid);
      if (a !== undefined && a !== t && isJob.has(a)) above.add(a);
    }
    jobAncestors.set(t, above);
  }

  const cardJobs = new Map<number, number[]>();
  const cardsByJob = new Map<number, number[]>();
  for (const [id, card] of cards) {
    if (!card.legal || card.isBasicLand || !card.nonland) continue;
    const held = (tags.cardTags.get(id) ?? []).filter((t) => isJob.has(t));
    const covered = new Set(held.flatMap((t) => [...(jobAncestors.get(t) ?? [])]));
    const own = held.filter((t) => !covered.has(t)).sort((a, b) => a - b);
    if (own.length === 0) continue;
    cardJobs.set(id, own);
    for (const t of own) {
      const list = cardsByJob.get(t);
      if (list) list.push(id);
      else cardsByJob.set(t, [id]);
    }
  }
  return { isJob, cardJobs, jobAncestors, cardsByJob };
}

/**
 * How many of a card's jobs are separate: jobs that share a job above them are one kind of thing, so they count once
 * (the connected groups when two jobs are joined by a shared ancestor).
 */
export function separateJobs(own: readonly number[], jobs: Pick<Jobs, 'jobAncestors'>): number {
  const parent = own.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root] ?? root;
    return root;
  };
  for (let i = 0; i < own.length; i++) {
    const a = jobs.jobAncestors.get(own[i] ?? -1) ?? new Set<number>();
    for (let j = i + 1; j < own.length; j++) {
      const b = jobs.jobAncestors.get(own[j] ?? -1) ?? new Set<number>();
      if ([...a].some((t) => b.has(t))) parent[find(i)] = find(j);
    }
  }
  return new Set(own.map((_, i) => find(i))).size;
}

/** The median of `values` with each value counted by its weight; the plain median when every weight is 0. */
export function weightedMedian(values: readonly number[], weights: readonly number[]): number {
  if (values.length === 0) throw new Error('weightedMedian: no values.');
  const order = values.map((v, i) => ({ v, w: Math.max(0, weights[i] ?? 0) })).sort((a, b) => a.v - b.v);
  const total = order.reduce((s, x) => s + x.w, 0);
  if (total <= 0) return order[Math.floor((order.length - 1) / 2)]?.v ?? 0;
  let run = 0;
  for (const x of order) {
    run += x.w;
    if (run >= total / 2) return x.v;
  }
  return order[order.length - 1]?.v ?? 0;
}

/** A card's new inputs under a commander's colours. */
export interface GradeInputs {
  /** The job's play-weighted median mana value minus the card's, at the card's best job: above 0 is cheaper than usual. */
  efficiencyBest: number;
  /** The same, averaged over the card's jobs. */
  efficiencyMean: number;
  /** The card's share of the play among cards doing the same job at the same mana value, at its best job. */
  jobShare: number;
  /** log(1 + separate jobs). */
  jobsAtOnce: number;
  /** 1 when the card does no job. */
  noJob: number;
  /** log of the lowest-priced regular printing in USD; 0 without a price. */
  logPrice: number;
  /** 1 when no printing has a price. */
  noPrice: number;
}

export const NO_GRADE_INPUTS: GradeInputs = {
  efficiencyBest: 0,
  efficiencyMean: 0,
  jobShare: 0,
  jobsAtOnce: 0,
  noJob: 1,
  logPrice: 0,
  noPrice: 1,
};

/** The price columns: the lowest-priced regular printing, `PRICE_FLOOR_USD` at least, or "no price". */
export function priceInputs(usd: number | null | undefined): Pick<GradeInputs, 'logPrice' | 'noPrice'> {
  return usd === null || usd === undefined || !Number.isFinite(usd) || usd < 0
    ? { logPrice: 0, noPrice: 1 }
    : { logPrice: Math.log(Math.max(usd, PRICE_FLOOR_USD)), noPrice: 0 };
}

/**
 * The price a card is read at: `card_stats.cheapest_usd`, the lowest nonfoil price, a foil or etched price only when no
 * printing has a nonfoil one (`sync-printings.ts`, `cheapest`). The cards whose stored price is above their lowest
 * nonfoil printing's: none, by construction, and the read refuses a file where it isn't so.
 */
export function pricedAboveRegular(
  rows: readonly { cardId: number; cheapestUsd: number | null; lowestNonfoilUsd: number | null }[],
): number[] {
  return rows
    .filter((r) => r.cheapestUsd !== null && r.lowestNonfoilUsd !== null && r.cheapestUsd > r.lowestNonfoilUsd)
    .map((r) => r.cardId);
}

export interface GradeWorld {
  cards: ReadonlyMap<number, GradeCard>;
  jobs: Jobs;
  /** card id → colour-baseline play rate (0 where too few decks could have run it). */
  play: ReadonlyMap<number, number>;
  /** card id → lowest-priced regular printing in USD. */
  prices: ReadonlyMap<number, number>;
}

/** Reads a card's inputs under a commander's colour identity; each job's medians and play are worked out once per identity. */
export function gradeReader(world: GradeWorld): (cardId: number, identity: number) => GradeInputs {
  const perJob = new Map<string, { median: number; playByValue: Map<number, number> }>();
  const jobStats = (job: number, identity: number) => {
    const key = `${identity}:${job}`;
    let stats = perJob.get(key);
    if (!stats) {
      const values: number[] = [];
      const weights: number[] = [];
      const playByValue = new Map<number, number>();
      for (const id of world.jobs.cardsByJob.get(job) ?? []) {
        const card = world.cards.get(id);
        if (!card || (card.identity & ~identity) !== 0) continue;
        const rate = world.play.get(id) ?? 0;
        values.push(card.manaValue);
        weights.push(rate);
        playByValue.set(card.manaValue, (playByValue.get(card.manaValue) ?? 0) + rate);
      }
      stats = { median: values.length > 0 ? weightedMedian(values, weights) : 0, playByValue };
      perJob.set(key, stats);
    }
    return stats;
  };

  return (cardId, identity) => {
    const price = priceInputs(world.prices.get(cardId));
    const card = world.cards.get(cardId);
    const own = world.jobs.cardJobs.get(cardId);
    if (!card || !own || own.length === 0) return { ...NO_GRADE_INPUTS, ...price };
    const rate = world.play.get(cardId) ?? 0;
    let best = -Infinity;
    let sum = 0;
    let share = 0;
    for (const job of own) {
      const stats = jobStats(job, identity);
      const efficiency = stats.median - card.manaValue;
      best = Math.max(best, efficiency);
      sum += efficiency;
      const pool = stats.playByValue.get(card.manaValue) ?? 0;
      if (pool > 0) share = Math.max(share, rate / pool);
    }
    return {
      efficiencyBest: best,
      efficiencyMean: sum / own.length,
      jobShare: share,
      jobsAtOnce: Math.log1p(separateJobs(own, world.jobs)),
      noJob: 0,
      ...price,
    };
  };
}

/** A deck as the play rates read it. */
export interface PlayDeck {
  identity: number;
  /** 'YYYY-MM'. */
  month: string;
  cardIds: readonly number[];
  /** Cards the app placed (T135): a deck counts only through the cards its owner chose. */
  appPlacedIds?: readonly number[];
}

/**
 * Each card's colour-baseline play rate over `decks`: the share of the decks that could have run it (its colours
 * allowed, updated in or after its release month) that did, 0 where fewer than `minDecks` could have.
 */
export function playRates(
  decks: readonly PlayDeck[],
  cards: ReadonlyMap<number, Pick<GradeCard, 'identity'> & { releaseMonth: string | null }>,
  minDecks: number,
): Map<number, number> {
  const ran = new Map<number, number>();
  const buckets = new Map<string, number>();
  for (const deck of decks) {
    const placed = new Set(deck.appPlacedIds ?? []);
    for (const id of deck.cardIds) {
      const release = cards.get(id)?.releaseMonth ?? null;
      if (!placed.has(id) && (release === null || deck.month >= release)) ran.set(id, (ran.get(id) ?? 0) + 1);
    }
    const key = `${deck.identity}|${deck.month}`;
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  const bucketList = [...buckets].map(([key, n]) => {
    const [identity, month] = key.split('|');
    return { identity: Number(identity), month: month ?? '', n };
  });
  const rates = new Map<number, number>();
  for (const [id, n] of ran) {
    const card = cards.get(id);
    if (!card) continue;
    let eligible = 0;
    for (const b of bucketList)
      if ((card.identity & ~b.identity) === 0 && (card.releaseMonth === null || b.month >= card.releaseMonth)) eligible += b.n;
    if (eligible >= minDecks && eligible > 0) rates.set(id, n / eligible);
  }
  return rates;
}
