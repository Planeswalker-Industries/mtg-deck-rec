/**
 * The card grade's inputs (T131): what a card does, how efficiently it does it against the other cards doing the same
 * job, how many separate jobs it does at once, its price as a sign of strength, and how it fits the commander. Each is a
 * plain function of the corpus and the catalog, so the fit (the worker's `eval-grade.ts`, `eval-ranker.ts`), the
 * precompute that stores the inputs (`precompute-grade.ts`) and the request (`grade-served.ts`) read the same numbers.
 *
 * A job is a functional Tagger tag held by between `THEME_TAG_MIN_CARDS` and `THEME_TAG_MAX_CARDS` spells: the bounds the
 * deck-health theme check uses, so a tag naming a card or two, and one every card holds, are not jobs. Jeska's Will holds
 * *ritual* and *impulsive draw*; Seething Song holds *ritual* alone.
 */

/** A tag on fewer cards than this names a card or two, not a theme a deck can be built on. */
export const THEME_TAG_MIN_CARDS = 30;
/** A tag on more cards than this is what cards in general do (a creature, a triggered ability): sharing it says nothing. */
export const THEME_TAG_MAX_CARDS = 2500;
/** A printing listed at less than a cent reads as a cent: the lowest price a store lists, and log needs a floor. */
export const PRICE_FLOOR_USD = 0.01;
/** Similar commanders whose decks lend their play rates: a vote broad enough to be stable, narrow enough to stay similar. */
export const SIMILAR_COMMANDERS = 20;
/** Fewest decks for a commander to lend its rates: below this its own rates are noise. */
export const SIMILAR_MIN_DECKS = 20;
/** Nonland slots of prior toward the corpus-wide tag shares: about two decks' worth, so one deck can't swing a profile. */
export const TAG_PRIOR_SLOTS = 130;
/** Rates below one deck in ten thousand are below what the corpus can resolve; logits are taken above it. */
export const GRADE_RATE_FLOOR = 1e-4;
/** Creature types of more than one word, matched whole before the rest of a subtype line splits on spaces. */
export const MULTI_WORD_CREATURE_TYPES = ['Time Lord'];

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

/** A job's cards under a commander's colours: their play-weighted median mana value, and their play per mana value. */
export interface JobStats {
  median: number;
  playByValue: ReadonlyMap<number, number>;
}

/** No card of the job fits the colours: the median reads 0 and no mana value holds any play. */
export const NO_JOB_STATS: JobStats = { median: 0, playByValue: new Map() };

/** A job's stats over the cards doing it that a commander of `identity` can run, each weighted by its colour-baseline play. */
export function jobStatsOf(world: Pick<GradeWorld, 'cards' | 'jobs' | 'play'>, job: number, identity: number): JobStats {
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
  return values.length > 0 ? { median: weightedMedian(values, weights), playByValue } : NO_JOB_STATS;
}

/** What `gradeInputsFrom` reads of one card. */
export interface GradeCardFacts<Job> {
  manaValue: number;
  /** Its jobs, most specific only (`findJobs`); empty for none. */
  jobs: readonly Job[];
  /** `separateJobs` over those jobs. */
  separateJobs: number;
  /** Its colour-baseline play (0 where too few decks could have run it). */
  rate: number;
  /** `card_stats.cheapest_usd`. */
  usd: number | null | undefined;
}

/** A card's job, efficiency and price inputs from its facts and its jobs' stats under the commander's colours. */
export function gradeInputsFrom<Job>(card: GradeCardFacts<Job>, statsOf: (job: Job) => JobStats): GradeInputs {
  const price = priceInputs(card.usd);
  if (card.jobs.length === 0) return { ...NO_GRADE_INPUTS, ...price };
  let best = -Infinity;
  let sum = 0;
  let share = 0;
  for (const job of card.jobs) {
    const stats = statsOf(job);
    const efficiency = stats.median - card.manaValue;
    best = Math.max(best, efficiency);
    sum += efficiency;
    const pool = stats.playByValue.get(card.manaValue) ?? 0;
    if (pool > 0) share = Math.max(share, card.rate / pool);
  }
  return {
    efficiencyBest: best,
    efficiencyMean: sum / card.jobs.length,
    jobShare: share,
    jobsAtOnce: Math.log1p(card.separateJobs),
    noJob: 0,
    ...price,
  };
}

/** Reads a card's inputs under a commander's colour identity; each job's stats are worked out once per identity. */
export function gradeReader(world: GradeWorld): (cardId: number, identity: number) => GradeInputs {
  const perJob = new Map<string, JobStats>();
  const statsFor = (identity: number) => (job: number) => {
    const key = `${identity}:${job}`;
    let stats = perJob.get(key);
    if (!stats) perJob.set(key, (stats = jobStatsOf(world, job, identity)));
    return stats;
  };
  return (cardId, identity) => {
    const card = world.cards.get(cardId);
    const own = card ? (world.jobs.cardJobs.get(cardId) ?? []) : [];
    return gradeInputsFrom(
      {
        manaValue: card?.manaValue ?? 0,
        jobs: own,
        separateJobs: own.length > 0 ? separateJobs(own, world.jobs) : 0,
        rate: world.play.get(cardId) ?? 0,
        usd: world.prices.get(cardId),
      },
      statsFor(identity),
    );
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

// ---------------------------------------------------------------------------------------------------------------------
// The commander fit and similar commanders

/** A tag's inverse frequency over tagged cards and its share of nonland slots over every counted deck, by tag index. */
export interface GradeTagStats {
  idf: (tag: number) => number;
  share: (tag: number) => number;
}

/** A tag profile: nonland slots, and slots per tag by tag index. */
export interface TagProfile {
  slots: number;
  counts: ArrayLike<number>;
}

export const EMPTY_TAG_PROFILE: TagProfile = { slots: 0, counts: [] };

/**
 * A tag profile's lift for a card: the idf-weighted mean over the card's tags of ln(share here / share everywhere), the
 * profile's shares smoothed toward the corpus-wide ones by `TAG_PRIOR_SLOTS`. 0 for an untagged card.
 */
export function tagLift(tags: readonly number[], profile: TagProfile, stats: GradeTagStats): number {
  let weighted = 0;
  let total = 0;
  for (const t of tags) {
    const g = stats.share(t);
    if (g <= 0) continue;
    const share = ((profile.counts[t] ?? 0) + TAG_PRIOR_SLOTS * g) / (profile.slots + TAG_PRIOR_SLOTS);
    const idf = stats.idf(t);
    weighted += idf * Math.log(share / g);
    total += idf;
  }
  return total > 0 ? weighted / total : 0;
}

const CREATURE_TYPES = /\b(Creature|Kindred|Tribal)\b/;

/** Creature subtypes on any face of a type line, lower case. */
export function creatureSubtypes(typeLine: string): string[] {
  const out = new Set<string>();
  for (const face of typeLine.split(' // ')) {
    const [types, subtypes] = face.split('—');
    if (!subtypes || !CREATURE_TYPES.test(types ?? '')) continue;
    let rest = subtypes;
    for (const t of MULTI_WORD_CREATURE_TYPES) {
      const whole = new RegExp(`\\b${t}\\b`, 'g');
      if (whole.test(rest)) out.add(t.toLowerCase());
      rest = rest.replace(whole, ' ');
    }
    for (const s of rest.trim().split(/\s+/)) if (s) out.add(s.toLowerCase());
  }
  return [...out];
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A pattern for creature types in oracle text, plural forms included (Elf, Elves; Fox, Foxes; Faerie, Faeries). */
export function typePattern(types: readonly string[]): RegExp | null {
  if (types.length === 0) return null;
  const forms = types.flatMap((t) => {
    const e = escapeRegExp(t);
    const out = [e, `${e}s`, `${e}es`];
    if (t.endsWith('f')) out.push(`${escapeRegExp(t.slice(0, -1))}ves`);
    if (t.endsWith('y')) out.push(`${escapeRegExp(t.slice(0, -1))}ies`);
    return out;
  });
  return new RegExp(`\\b(${forms.join('|')})\\b`);
}

/** Every creature type a card's printings show, each with its inverse frequency over creature cards. */
export interface CreatureTypes {
  idf: ReadonlyMap<string, number>;
  /** `typePattern` over every type, in the order the types were listed. */
  pattern: RegExp | null;
}

/** The creature types, from `[type, idf]` in a fixed order (the pattern tries them in that order). */
export function creatureTypes(entries: readonly (readonly [string, number])[]): CreatureTypes {
  return { idf: new Map(entries), pattern: typePattern(entries.map(([t]) => t)) };
}

/** Each creature type's inverse frequency over creature cards (by type line), in the order the cards are given. */
export function creatureTypeIdf(typeLines: Iterable<string>): [string, number][] {
  const counts = new Map<string, number>();
  let creatureCards = 0;
  for (const line of typeLines) {
    const s = creatureSubtypes(line);
    if (s.length === 0) continue;
    creatureCards++;
    for (const t of s) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return [...counts].map(([t, n]) => [t, Math.log(creatureCards / n)]);
}

/** The creature type a plural form in oracle text stands for. */
export function singularType(word: string, types: Pick<CreatureTypes, 'idf'>): string {
  if (types.idf.has(word)) return word;
  for (const [suffix, replace] of [
    ['ves', 'f'],
    ['ies', 'y'],
    ['es', ''],
    ['s', ''],
  ] as const) {
    if (word.endsWith(suffix)) {
      const s = word.slice(0, -suffix.length) + replace;
      if (types.idf.has(s)) return s;
    }
  }
  return word;
}

/** One `typePattern` per creature type, for `namedTypesOf`. */
export const singleTypePatterns = (types: readonly string[]): (readonly [string, RegExp])[] =>
  types.map((t) => [t, typePattern([t])!] as const);

/**
 * The creature types a card's text names, each type tested alone with `typePattern` (`singleTypePatterns`): a pattern of
 * several types matches exactly when one of them does, so "the text names one of these types" is a test of this list.
 */
export function namedTypesOf(text: string, patterns: readonly (readonly [string, RegExp])[]): string[] {
  if (!text) return [];
  // Every form of a type starts with the type less its last letter: a cheap test before the pattern.
  return patterns.filter(([t, pattern]) => text.includes(t.length > 1 ? t.slice(0, -1) : t) && pattern.test(text)).map(([t]) => t);
}

/** The creature types the commanders are, and those their text names. */
export interface CommanderTribes {
  own: ReadonlySet<string>;
  named: ReadonlySet<string>;
}

/** The commanders' tribes from their type lines and their oracle text (every face, lower case). */
export function commanderTribes(commanders: readonly { typeLine: string; text: string }[], types: CreatureTypes): CommanderTribes {
  const own = new Set(commanders.flatMap((c) => creatureSubtypes(c.typeLine)));
  const named = new Set<string>();
  if (types.pattern) {
    const global = new RegExp(types.pattern.source, 'g');
    for (const c of commanders) for (const m of c.text.matchAll(global)) named.add(singularType(m[0], types));
  }
  return { own, named };
}

/** A commander set's content for finding similar ones: its tags, creature types and the types its text names, each by inverse frequency. */
export function commanderVector(
  tagSets: readonly (readonly number[])[],
  stats: Pick<GradeTagStats, 'idf'>,
  tribes: CommanderTribes,
  types: Pick<CreatureTypes, 'idf'>,
): Map<string, number> {
  const v = new Map<string, number>();
  for (const tags of tagSets) for (const t of tags) v.set(`t${t}`, stats.idf(t));
  for (const s of tribes.own) v.set(`s${s}`, types.idf.get(s) ?? 0);
  for (const s of tribes.named) v.set(`n${s}`, types.idf.get(s) ?? 0);
  return v;
}

export function cosine(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, x] of a) {
    na += x * x;
    const y = b.get(k);
    if (y !== undefined) dot += x * y;
  }
  for (const y of b.values()) nb += y * y;
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * The `SIMILAR_COMMANDERS` keys nearest a commander set, by cosine of their vectors (the keys with `SIMILAR_MIN_DECKS`
 * decks or more), the set's own key left out; ties by key ('id' or 'id:id', the eval's key).
 */
export function similarKeys(
  vector: ReadonlyMap<string, number>,
  keyVectors: Iterable<readonly [string, ReadonlyMap<string, number>]>,
  ownKey: string | null,
): { key: string; weight: number }[] {
  return [...keyVectors]
    .filter(([k]) => k !== ownKey)
    .map(([key, v]) => ({ key, weight: cosine(vector, v) }))
    .filter((s) => s.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key))
    .slice(0, SIMILAR_COMMANDERS);
}

/** One similar commander key as the similar rate reads it. */
export interface SimilarKey {
  weight: number;
  /** The key's counted decks. */
  decks: number;
  identity: number;
  /** The key's counted decks running the card. */
  decksWith: (cardId: number) => number;
}

/**
 * Similar commanders' rate for a card: each similar key whose colours allow it, its decks running the card shrunk toward
 * the card's colour baseline by `alpha`, averaged by similarity; the baseline when none can run it.
 */
export function similarRate(cardId: number, cardIdentity: number, baseline: number, similar: readonly SimilarKey[], alpha: number): number {
  let num = 0;
  let den = 0;
  for (const s of similar) {
    if ((cardIdentity & ~s.identity) !== 0) continue;
    num += (s.weight * (s.decksWith(cardId) + alpha * baseline)) / (s.decks + alpha);
    den += s.weight;
  }
  return den > 0 ? num / den : baseline;
}

export const gradeLogit = (p: number): number => {
  const q = Math.min(1 - GRADE_RATE_FLOOR, Math.max(GRADE_RATE_FLOOR, p));
  return Math.log(q / (1 - q));
};

/** What a commander set lends every card's fit to it. */
export interface CommanderFitContext {
  stats: GradeTagStats;
  types: Pick<CreatureTypes, 'idf'>;
  /** The set's own decks' tag profile; empty without decks. */
  ownTags: TagProfile;
  /** Similar commanders' tag profiles, each at its similarity. */
  similarTags: TagProfile;
  /** The commanders' tags (parents included) → idf, and the vector's length (`commanderTagVector`). */
  commanderTags: ReadonlyMap<number, number>;
  commanderNorm: number;
  tribes: CommanderTribes;
  /** Whether the commanders' text names a keyword, on word boundaries ("flash" is not "flashback"). */
  namesKeyword: (keyword: string) => boolean;
  /** Similar commanders' rate for the card (`similarRate`). */
  similarRate: (cardId: number) => number;
}

/** What a card's fit to a commander reads of the card. */
export interface CommanderFitCard {
  /** Functional tags, parents included, by the context's tag index. */
  tags: readonly number[];
  /** `creatureSubtypes` of its type line. */
  subtypes: readonly string[];
  /** Whether its text names one of the commanders' tribes (`namesAnyTribe`). */
  namesTribe: boolean;
  /** Scryfall keywords, lower case. */
  keywords: readonly string[];
}

/** The commanders' tags (parents included), each at its idf, and the vector's length. */
export function commanderTagVector(
  tagSets: readonly (readonly number[])[],
  stats: Pick<GradeTagStats, 'idf'>,
): { vector: Map<number, number>; norm: number } {
  const vector = new Map<number, number>();
  for (const tags of tagSets) for (const t of tags) vector.set(t, stats.idf(t));
  return { vector, norm: Math.sqrt([...vector.values()].reduce((s, x) => s + x * x, 0)) };
}

/** Whether a card's named types (`namedTypesOf`) include one of the commanders' own or named types. */
export const namesAnyTribe = (named: readonly string[], tribes: CommanderTribes): boolean =>
  named.some((t) => tribes.own.has(t) || tribes.named.has(t));

/** The commanders' own creature types and the ones their text names, together: what `namesTribe` tests a card's text for. */
export const tribeTypes = (tribes: CommanderTribes): string[] => [...new Set([...tribes.own, ...tribes.named])];

/** Whether the commanders' text names a keyword, memoised per keyword. */
export function keywordNamer(commanderText: string): (keyword: string) => boolean {
  const memo = new Map<string, boolean>();
  return (keyword) => {
    let named = memo.get(keyword);
    if (named === undefined) memo.set(keyword, (named = new RegExp(`\\b${escapeRegExp(keyword)}\\b`).test(commanderText)));
    return named;
  };
}

/** A card's commander-fit and similar-commander inputs. */
export interface CommanderFit {
  commanderTagProfile: number;
  commanderTagsCosine: number;
  untagged: number;
  commanderTribe: number;
  namesCommanderTribe: number;
  commanderKeywords: number;
  similarRateLogit: number;
  similarTags: number;
}

/**
 * A card's fit to the commander, before the rest of the deck is known: its tags against the commander's decks' and the
 * commanders' own, its creature types and keywords against theirs, and similar commanders' play and tags.
 */
export function commanderFit(cardId: number, card: CommanderFitCard, ctx: CommanderFitContext): CommanderFit {
  let dot = 0;
  let norm = 0;
  for (const t of card.tags) {
    const idf = ctx.stats.idf(t);
    norm += idf * idf;
    dot += idf * (ctx.commanderTags.get(t) ?? 0);
  }
  // The rarest creature type the card shares with the commanders' own or named types: Human says little, Spider a lot.
  let shared = 0;
  for (const s of card.subtypes) if (ctx.tribes.own.has(s) || ctx.tribes.named.has(s)) shared = Math.max(shared, ctx.types.idf.get(s) ?? 0);
  return {
    similarRateLogit: gradeLogit(ctx.similarRate(cardId)),
    similarTags: tagLift(card.tags, ctx.similarTags, ctx.stats),
    commanderTagProfile: tagLift(card.tags, ctx.ownTags, ctx.stats),
    commanderTagsCosine: norm > 0 && ctx.commanderNorm > 0 ? dot / Math.sqrt(norm) / ctx.commanderNorm : 0,
    untagged: card.tags.length === 0 ? 1 : 0,
    commanderTribe: shared,
    namesCommanderTribe: card.namesTribe ? 1 : 0,
    commanderKeywords: Math.log1p(card.keywords.filter(ctx.namesKeyword).length),
  };
}
