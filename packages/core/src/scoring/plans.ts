import { seededRandom } from './evaluate';

/**
 * Plans (T122): what a deck is trying to do, learned from the corpus. Offline only: the eval fits and reads them; nothing
 * here is stored on hosted or served.
 *
 * The model is a KL non-negative matrix factorisation of the base decks' deck × card matrix (1 when the deck plays the
 * card), with a fixed multiplicative background. Deck d, of colour identity g, plays card c at the modelled rate
 *
 *   Λ_dc = B_gc · Σ_k W_dk · H_kc
 *
 * - B_g, the **background**, is the play rate of each card in base decks of those colours, shrunk toward its overall
 *   rate: a fixed row, never learned.
 * - H_kc, **plan k**'s loading on the card, is its **lift** over the colours' rate: a staple every plan's decks play at
 *   the usual rate sits at about 1, a plan's own cards well above. Each plan row is rescaled every iteration so its decks
 *   play as many cards as typical decks of their colours (a plan reshapes which cards, not how many), which pins lift 1.
 *   One plan can span colour identities.
 * - W_d, the deck's weight on each plan; normalised, its **mixture**.
 *
 * Fitted by Lee and Seung's multiplicative updates. Where the deck plays the card, B cancels out of the updates' sums, so
 * an iteration costs a pass over the matrix's nonzeros plus the plans' normalisers. Per-deck mixtures exist only in
 * memory, for `commanderMixes` and `planTagCounts`; the cache never holds them.
 *
 * (An additive background, baseline + plans, was tried first: on a planted corpus its weight fell to 0, since plans that
 * carry their own staples fit better than a colour-wide row that also predicts other plans' cards.)
 */

/** A card enters the fit when at least this many base decks play it: fewer can't place it in a plan, and the long tail
 * of one-off cards would outnumber the rest of the matrix. */
export const PLAN_MIN_CARD_DECKS = 20;
/** Cards kept per plan in the model and its cache, by expected rate in the plan's decks: a plan's tail past this carries
 * little of it (`keptMass` reports how much), and 1,000 is more than any reader looks at. */
export const PLAN_TOP_CARDS = 1000;
/** A deck counts toward a plan's tag counts when the plan holds at least half its mixture: the deck is mostly that plan,
 * so its tags say what the plan needs. */
export const PLAN_DOMINANT_SHARE = 0.5;
/** Fewest dominated decks for a plan's tag counts: at 20 decks, the mean count of a tag a deck runs about 5 of is
 * within about half a card (Poisson sd √5 / √20). Fewer, and the plan gets none rather than noise. */
export const PLAN_MIN_DOMINANT_DECKS = 20;
/** Fold-in iterations by default: a single deck's mixture settles within a few dozen updates once the plans are fixed. */
export const PLAN_FOLD_IN_ITERATIONS = 50;

/** Random Acol start (Langville et al. 2006): each plan begins as the mean lift profile of this many random decks, so it
 * starts in a region the data occupies; one deck is too noisy, many blur into the average deck. */
const START_DECKS_PER_PLAN = 5;
/** Starting lift of cards outside a plan's start decks: small but positive, so the updates can still raise it. */
const START_FLOOR_LIFT = 0.05;
/** After the warm-up, a plan holding under this share of a deck's weight (0.006 of a card in a 60-card deck) is set to
 * zero for that deck. Multiplicative updates would only shrink it further, and skipping it is what makes the fit cost
 * scale with the plans a deck uses rather than all K. */
const PRUNE_SHARE = 1e-4;
/** Iterations before pruning starts: early on every plan is still close to its start. */
const PRUNE_AFTER_ITERATIONS = 10;
/** Floor on a modelled rate so its log and reciprocal stay finite. */
const MIN_RATE = 1e-12;
/** Plan cache format: the magic word, then its version. */
const CACHE_MAGIC = 0x314e4c50; // "PLN1" little-endian
const CACHE_VERSION = 1;
/** Bytes before the cache's JSON header: magic and header length, 4 bytes each. */
const CACHE_PREAMBLE_BYTES = 8;
/** Typed-array blocks start on 4-byte boundaries. */
const BLOCK_ALIGN_BYTES = 4;

/** A deck as the plan model sees it: its commander key, colour identity (bits) and nonland, non-basic cards. */
export interface PlanDeck {
  key: string;
  identity: number;
  cards: readonly number[];
}

export interface PlanModel {
  k: number;
  /** Plan p's kept cards are planCards[planStart[p] … planStart[p + 1]), highest expected rate first. */
  planStart: Int32Array;
  planCards: Int32Array;
  /** H: lift over the colours' rate with the background on; with it off, plain NMF loadings (mean 1). */
  planLoadings: Float32Array;
  /** The fitted cards, ascending, and each one's column. */
  vocab: Int32Array;
  column: Map<number, number>;
  /** The colour identities seen in the fit, ascending, and each one's row. */
  identities: Int32Array;
  identityRow: Map<number, number>;
  /** B: the colours' smoothed play rates, identities × vocab; null when fitted without a background (every rate 1). */
  rates: Float32Array | null;
  /** Σ_c B_gc · H_kc over the full H, identities × plans: fold-in's denominators, exact even though H is truncated. */
  planNorms: Float32Array;
  /** Card → the plans that keep it and its loadings there, for fold-in. */
  byCard: Map<number, { plans: Int32Array; loadings: Float32Array }>;
}

/** Each deck's mixture, one row of K per input deck, in memory only. Row d sums to 1, or is all zeros when the deck had
 * no fitted cards. */
export interface DeckMixtures {
  k: number;
  plans: Float32Array;
}

export interface PlanFitInfo {
  k: number;
  background: boolean;
  iterations: number;
  minCardDecks: number;
  rateSmoothing: number;
  seed: number;
  decks: number;
  cards: number;
  nonzeros: number;
  /** Mean share of a plan's expected cards (lift × overall rate) its kept cards hold. */
  keptMass: number;
  /** Generalised KL divergence per nonzero during each iteration: it should fall and level off. */
  objective: number[];
}

export interface FitPlansInput {
  decks: readonly PlanDeck[];
  background: boolean;
  k: number;
  iterations: number;
  seed: number;
  /** Decks of prior each colour rate is shrunk with toward the card's overall rate: the corpus's `shrinkAlpha`. */
  rateSmoothing: number;
  minCardDecks?: number;
  /** A card's colour identity (bits). Given, a card outside a deck's colours has rate 0 there instead of a smoothed one. */
  cardIdentity?: (cardId: number) => number;
  /** Called after each iteration, for progress logs on long fits. */
  onIteration?: (progress: PlanFitProgress) => void;
}

export interface PlanFitProgress {
  iteration: number;
  objective: number;
  /** Mean plans a deck still has weight on: what an iteration's cost scales with once pruning starts. */
  meanActivePlans: number;
}

export interface PlanFit {
  model: PlanModel;
  mixtures: DeckMixtures;
  info: PlanFitInfo;
}

/** A card's colours' rate in the model: B_gc. 1 without a background, 0 for a card or colours it never saw. */
export function colourRate(model: PlanModel, identity: number, cardId: number): number {
  const g = model.identityRow.get(identity);
  const c = model.column.get(cardId);
  if (g === undefined || c === undefined) return 0;
  return model.rates ? model.rates[g * model.vocab.length + c]! : 1;
}

/** Fits K plans to the decks (base decks only: the caller's split decides). Deterministic for a seed and deck order. */
export function fitPlans(input: FitPlansInput): PlanFit {
  const { decks, k, iterations, seed, rateSmoothing } = input;
  const minCardDecks = input.minCardDecks ?? PLAN_MIN_CARD_DECKS;

  // Vocabulary: cards in enough decks, by card id.
  const deckFreq = new Map<number, number>();
  const unique = decks.map((d) => [...new Set(d.cards)]);
  for (const cards of unique) for (const c of cards) deckFreq.set(c, (deckFreq.get(c) ?? 0) + 1);
  const vocab = Int32Array.from([...deckFreq].filter(([, n]) => n >= minCardDecks).map(([c]) => c)).sort();
  const column = new Map([...vocab].map((c, i) => [c, i]));
  const cardCount = vocab.length;

  // The deck × card matrix as compressed rows, columns ascending.
  const rowStart = new Int32Array(decks.length + 1);
  for (let d = 0; d < decks.length; d++) {
    let n = 0;
    for (const c of unique[d]!) if (column.has(c)) n++;
    rowStart[d + 1] = rowStart[d]! + n;
  }
  const nonzeros = rowStart[decks.length]!;
  const cols = new Int32Array(nonzeros);
  for (let d = 0; d < decks.length; d++) {
    const row = unique[d]!.flatMap((c) => (column.has(c) ? [column.get(c)!] : [])).sort((a, b) => a - b);
    cols.set(row, rowStart[d]!);
  }

  // Backgrounds: each identity's play rates, shrunk toward the overall rate; 0 where the card is outside the colours.
  const identities = Int32Array.from(new Set(decks.map((d) => d.identity))).sort();
  const identityRow = new Map([...identities].map((g, i) => [g, i]));
  const deckRow = Int32Array.from(decks, (d) => identityRow.get(d.identity)!);
  const identityCount = identities.length;
  const overall = new Float64Array(cardCount);
  for (let i = 0; i < nonzeros; i++) overall[cols[i]!]!++;
  for (let c = 0; c < cardCount; c++) overall[c] = overall[c]! / Math.max(decks.length, 1);
  let rates: Float32Array | null = null;
  if (input.background) {
    rates = new Float32Array(identityCount * cardCount);
    const deckCounts = new Float64Array(identityCount);
    for (let d = 0; d < decks.length; d++) {
      deckCounts[deckRow[d]!]!++;
      for (let i = rowStart[d]!; i < rowStart[d + 1]!; i++) rates[deckRow[d]! * cardCount + cols[i]!]!++;
    }
    const legal = (g: number, c: number) => !input.cardIdentity || (input.cardIdentity(vocab[c]!) & ~identities[g]!) === 0;
    for (let g = 0; g < identityCount; g++) {
      for (let c = 0; c < cardCount; c++) {
        const i = g * cardCount + c;
        rates[i] = legal(g, c) ? (rates[i]! + rateSmoothing * overall[c]!) / (deckCounts[g]! + rateSmoothing) : 0;
      }
    }
  }
  const rate = (g: number, c: number) => (rates ? rates[g * cardCount + c]! : 1);

  // Start: each plan the mean lift profile of a few random decks (card-major H, so a card's K loadings sit together);
  // each deck's weights random around an even split.
  const random = seededRandom(seed);
  const loadings = new Float32Array(cardCount * k).fill(START_FLOOR_LIFT);
  const withCards = [...decks.keys()].filter((d) => rowStart[d + 1]! > rowStart[d]!);
  for (let p = 0; p < k && withCards.length > 0; p++) {
    for (let j = 0; j < START_DECKS_PER_PLAN; j++) {
      const d = withCards[Math.floor(random() * withCards.length)]!;
      for (let i = rowStart[d]!; i < rowStart[d + 1]!; i++) {
        loadings[cols[i]! * k + p] =
          loadings[cols[i]! * k + p]! + 1 / START_DECKS_PER_PLAN / Math.max(rate(deckRow[d]!, cols[i]!), MIN_RATE);
      }
    }
  }
  const weights = new Float32Array(decks.length * k);
  for (const d of withCards) for (let p = 0; p < k; p++) weights[d * k + p] = (0.5 + random()) / k;

  const active = new Int32Array(k);
  const weightNumerator = new Float64Array(k);
  const loadingNumerator = new Float32Array(cardCount * k);
  const norms = new Float64Array(identityCount * k);
  const identityWeights = new Float64Array(identityCount * k);
  const expected = new Float64Array(k);
  const scaled = new Float64Array(k);
  const objective: number[] = [];
  let logRateSum = 0;
  if (rates)
    for (let d = 0; d < decks.length; d++)
      for (let i = rowStart[d]!; i < rowStart[d + 1]!; i++) logRateSum += Math.log(rate(deckRow[d]!, cols[i]!));

  for (let iteration = 0; iteration < iterations; iteration++) {
    planNormsOf(loadings, rates, identityCount, cardCount, k, norms);
    loadingNumerator.fill(0);
    identityWeights.fill(0);
    let modelled = 0;
    let logPlanRates = 0;
    const prune = iteration >= PRUNE_AFTER_ITERATIONS;
    let activeSum = 0;
    for (const d of withCards) {
      const start = rowStart[d]!;
      const end = rowStart[d + 1]!;
      const w = d * k;
      const g = deckRow[d]!;
      let activeCount = 0;
      for (let p = 0; p < k; p++) if (weights[w + p]! > 0) active[activeCount++] = p;

      // W, with H fixed. B cancels out of the numerator: B·H / (B·Σ W·H).
      for (let a = 0; a < activeCount; a++) weightNumerator[active[a]!] = 0;
      for (let i = start; i < end; i++) {
        const h = cols[i]! * k;
        let mu = 0;
        for (let a = 0; a < activeCount; a++) mu += weights[w + active[a]!]! * loadings[h + active[a]!]!;
        const r = 1 / Math.max(mu, MIN_RATE);
        for (let a = 0; a < activeCount; a++) {
          const p = active[a]!;
          weightNumerator[p] = weightNumerator[p]! + loadings[h + p]! * r;
        }
      }
      let total = 0;
      for (let a = 0; a < activeCount; a++) {
        const p = active[a]!;
        const norm = norms[g * k + p]!;
        weights[w + p] = norm > 0 ? (weights[w + p]! * weightNumerator[p]!) / norm : 0;
        total += weights[w + p]!;
      }
      let kept = 0;
      for (let a = 0; a < activeCount; a++) {
        const p = active[a]!;
        if (weights[w + p]! === 0 || (prune && weights[w + p]! < PRUNE_SHARE * total)) weights[w + p] = 0;
        else active[kept++] = p;
      }
      activeCount = kept;
      activeSum += activeCount;

      // H's numerators, with the new W.
      for (let i = start; i < end; i++) {
        const h = cols[i]! * k;
        let mu = 0;
        for (let a = 0; a < activeCount; a++) mu += weights[w + active[a]!]! * loadings[h + active[a]!]!;
        mu = Math.max(mu, MIN_RATE);
        logPlanRates += Math.log(mu);
        for (let a = 0; a < activeCount; a++) {
          const p = active[a]!;
          loadingNumerator[h + p] = loadingNumerator[h + p]! + weights[w + p]! / mu;
        }
      }
      for (let a = 0; a < activeCount; a++) {
        const p = active[a]!;
        identityWeights[g * k + p] = identityWeights[g * k + p]! + weights[w + p]!;
        modelled += weights[w + p]! * norms[g * k + p]!;
      }
    }
    objective.push(nonzeros === 0 ? 0 : (modelled - logPlanRates - logRateSum - nonzeros) / nonzeros);
    input.onIteration?.({ iteration, objective: objective.at(-1)!, meanActivePlans: activeSum / Math.max(withCards.length, 1) });

    // H, with W fixed: the denominator Σ_d B_{g(d)c} · W_dk is Σ_g B_gc · (the identity's summed weights). Then each
    // plan is rescaled so its decks' expected card count, Σ_c that denominator · H_kc, equals their colours' (H = 1).
    expected.fill(0);
    scaled.fill(0);
    for (let c = 0; c < cardCount; c++) {
      for (let p = 0; p < k; p++) {
        let denominator = 0;
        for (let g = 0; g < identityCount; g++) denominator += rate(g, c) * identityWeights[g * k + p]!;
        const i = c * k + p;
        if (denominator > 0) loadings[i] = (loadings[i]! * loadingNumerator[i]!) / denominator;
        expected[p] = expected[p]! + denominator;
        scaled[p] = scaled[p]! + denominator * loadings[i]!;
      }
    }
    for (let p = 0; p < k; p++) {
      if (!(scaled[p]! > 0)) continue;
      const factor = expected[p]! / scaled[p]!;
      for (let c = 0; c < cardCount; c++) loadings[c * k + p] = loadings[c * k + p]! * factor;
      for (const d of withCards) weights[d * k + p] = weights[d * k + p]! / factor;
    }
  }

  // Each deck's mixture, normalised over the plans.
  const mixturePlans = new Float32Array(decks.length * k);
  for (let d = 0; d < decks.length; d++) {
    let total = 0;
    for (let p = 0; p < k; p++) total += weights[d * k + p]!;
    if (total > 0) for (let p = 0; p < k; p++) mixturePlans[d * k + p] = weights[d * k + p]! / total;
  }

  // The model: each plan's cards by expected rate in its decks (lift × overall rate; the loading alone without a
  // background), and the normalisers from the full H.
  const planNorms = new Float32Array(identityCount * k);
  planNormsOf(loadings, rates, identityCount, cardCount, k, norms);
  planNorms.set(norms);
  const weight = (c: number, p: number) => loadings[c * k + p]! * (rates ? overall[c]! : 1);
  const planStart = new Int32Array(k + 1);
  const keptCards: number[] = [];
  const keptLoadings: number[] = [];
  let keptMass = 0;
  for (let p = 0; p < k; p++) {
    const order: number[] = [];
    let mass = 0;
    for (let c = 0; c < cardCount; c++) {
      if (loadings[c * k + p]! > 0) order.push(c);
      mass += weight(c, p);
    }
    order.sort((a, b) => weight(b, p) - weight(a, p) || a - b);
    let kept = 0;
    for (const c of order.slice(0, PLAN_TOP_CARDS)) {
      keptCards.push(vocab[c]!);
      keptLoadings.push(loadings[c * k + p]!);
      kept += weight(c, p);
    }
    keptMass += mass > 0 ? kept / mass : 0;
    planStart[p + 1] = keptCards.length;
  }
  const model = buildPlanModel(
    k,
    planStart,
    Int32Array.from(keptCards),
    Float32Array.from(keptLoadings),
    vocab,
    identities,
    rates,
    planNorms,
  );

  return {
    model,
    mixtures: { k, plans: mixturePlans },
    info: {
      k,
      background: input.background,
      iterations,
      minCardDecks,
      rateSmoothing,
      seed,
      decks: decks.length,
      cards: cardCount,
      nonzeros,
      keptMass: k === 0 ? 0 : keptMass / k,
      objective,
    },
  };
}

/** Σ_c B_gc · H_kc for every identity and plan, into `out` (identities × plans). */
function planNormsOf(
  loadings: Float32Array,
  rates: Float32Array | null,
  identityCount: number,
  cardCount: number,
  k: number,
  out: Float64Array,
) {
  out.fill(0);
  for (let g = 0; g < identityCount; g++) {
    for (let c = 0; c < cardCount; c++) {
      const b = rates ? rates[g * cardCount + c]! : 1;
      if (b === 0) continue;
      for (let p = 0; p < k; p++) out[g * k + p] = out[g * k + p]! + b * loadings[c * k + p]!;
    }
  }
}

/** The model from its stored parts, with the indexes fold-in reads: the fit and the cache both build it here, and tests
 * build hand-made models with it. */
export function buildPlanModel(
  k: number,
  planStart: Int32Array,
  planCards: Int32Array,
  planLoadings: Float32Array,
  vocab: Int32Array,
  identities: Int32Array,
  rates: Float32Array | null,
  planNorms: Float32Array,
): PlanModel {
  const perCard = new Map<number, { plans: number[]; loadings: number[] }>();
  for (let p = 0; p < k; p++) {
    for (let i = planStart[p]!; i < planStart[p + 1]!; i++) {
      const entry = perCard.get(planCards[i]!) ?? { plans: [], loadings: [] };
      entry.plans.push(p);
      entry.loadings.push(planLoadings[i]!);
      perCard.set(planCards[i]!, entry);
    }
  }
  const byCard = new Map([...perCard].map(([c, e]) => [c, { plans: Int32Array.from(e.plans), loadings: Float32Array.from(e.loadings) }]));
  return {
    k,
    planStart,
    planCards,
    planLoadings,
    vocab,
    column: new Map([...vocab].map((c, i) => [c, i])),
    identities,
    identityRow: new Map([...identities].map((g, i) => [g, i])),
    rates,
    planNorms,
    byCard,
  };
}

/** The plan mixture of a deck, partial or whole, with the plans fixed: sums to 1, or all zeros when no card is in a
 * plan's kept cards or the colours weren't in the fit. */
export function foldIn(
  model: PlanModel,
  cardIds: readonly number[],
  identity: number,
  iterations: number = PLAN_FOLD_IN_ITERATIONS,
): Float32Array {
  const { k } = model;
  const mixture = new Float32Array(k);
  const g = model.identityRow.get(identity);
  const cards = [...new Set(cardIds)].flatMap((c) => model.byCard.get(c) ?? []);
  if (g === undefined || cards.length === 0) return mixture;

  const weights = new Float64Array(k).fill(1 / k);
  const numerator = new Float64Array(k);
  for (let iteration = 0; iteration < iterations; iteration++) {
    numerator.fill(0);
    for (const entry of cards) {
      let mu = 0;
      for (let i = 0; i < entry.plans.length; i++) mu += weights[entry.plans[i]!]! * entry.loadings[i]!;
      const r = 1 / Math.max(mu, MIN_RATE);
      for (let i = 0; i < entry.plans.length; i++) {
        const p = entry.plans[i]!;
        numerator[p] = numerator[p]! + entry.loadings[i]! * r;
      }
    }
    for (let p = 0; p < k; p++) {
      const norm = model.planNorms[g * k + p]!;
      weights[p] = norm > 0 ? (weights[p]! * numerator[p]!) / norm : 0;
    }
  }

  let total = 0;
  for (let p = 0; p < k; p++) total += weights[p]!;
  if (total > 0) for (let p = 0; p < k; p++) mixture[p] = weights[p]! / total;
  return mixture;
}

/** Σ_k θ_k · H_kc: the card's lift over its colours' rate under a deck's mixture θ. 0 when no plan θ weighs keeps it. */
export function mixtureLift(model: PlanModel, theta: Float32Array, cardId: number): number {
  const entry = model.byCard.get(cardId);
  if (!entry) return 0;
  let lift = 0;
  for (let i = 0; i < entry.plans.length; i++) lift += theta[entry.plans[i]!]! * entry.loadings[i]!;
  return lift;
}

/** Σ_k θ_k · Σ_c B_gc · H_kc: the cards a deck of these colours plays under θ, the denominator of a card's probability
 * under the mixture (B_gc · lift over this). 0 for colours the fit never saw. */
export function mixtureCards(model: PlanModel, theta: Float32Array, identity: number): number {
  const g = model.identityRow.get(identity);
  if (g === undefined) return 0;
  let cards = 0;
  for (let p = 0; p < model.k; p++) cards += theta[p]! * model.planNorms[g * model.k + p]!;
  return cards;
}

export interface CommanderMixes {
  k: number;
  /** Commander key → its colours, its decks with any plan mass, and its mean mixture shrunk toward its colours'. */
  byCommander: Map<string, { identity: number; decks: number; mix: Float32Array }>;
  /** Colour identity → the mean mixture of its decks. */
  byIdentity: Map<number, Float32Array>;
  /** The decks of prior each commander's mean is shrunk with, by empirical Bayes; null when commanders' means spread no
   * more than their own decks' noise explains, so every commander takes its colours' mix. */
  priorDecks: number | null;
}

/**
 * Each commander's plan mix: the mean of its decks' mixtures, shrunk toward its colour identity's mean as
 * (n · mean + α · colours) / (n + α), the same form the play rates use.
 *
 * α comes from the data (empirical Bayes, method of moments): a commander's mean differs from its colours' by the true
 * spread between commanders (τ²) plus its decks' noise (σ² / n), so τ² = mean over commanders of
 * (‖mean − colours‖² − σ² / n), with σ² the pooled within-commander variance, both summed over the plans. Then
 * α = σ² / τ²: one α for every plan, so a shrunk mix still sums to 1.
 */
export function commanderMixes(decks: readonly PlanDeck[], mixtures: DeckMixtures): CommanderMixes {
  const { k, plans } = mixtures;
  const hasMass = (d: number) => {
    for (let p = 0; p < k; p++) if (plans[d * k + p]! > 0) return true;
    return false;
  };

  const commanders = new Map<string, { identity: number; decks: number[] }>();
  const identities = new Map<number, { sum: Float64Array; decks: number }>();
  for (let d = 0; d < decks.length; d++) {
    if (!hasMass(d)) continue;
    const deck = decks[d]!;
    const commander = commanders.get(deck.key) ?? { identity: deck.identity, decks: [] };
    commander.decks.push(d);
    commanders.set(deck.key, commander);
    const colours = identities.get(deck.identity) ?? { sum: new Float64Array(k), decks: 0 };
    for (let p = 0; p < k; p++) colours.sum[p] = colours.sum[p]! + plans[d * k + p]!;
    colours.decks++;
    identities.set(deck.identity, colours);
  }
  const byIdentity = new Map([...identities].map(([g, c]) => [g, Float32Array.from(c.sum, (v) => v / c.decks)]));

  const means = new Map<string, Float64Array>();
  let within = 0;
  let withinDegrees = 0;
  for (const [key, c] of commanders) {
    const mean = new Float64Array(k);
    for (const d of c.decks) for (let p = 0; p < k; p++) mean[p] = mean[p]! + plans[d * k + p]!;
    for (let p = 0; p < k; p++) mean[p] = mean[p]! / c.decks.length;
    means.set(key, mean);
    for (const d of c.decks) for (let p = 0; p < k; p++) within += (plans[d * k + p]! - mean[p]!) ** 2;
    withinDegrees += c.decks.length - 1;
  }
  const noise = withinDegrees > 0 ? within / withinDegrees : 0;
  let spread = 0;
  for (const [key, c] of commanders) {
    const mean = means.get(key)!;
    const colours = byIdentity.get(c.identity)!;
    let distance = 0;
    for (let p = 0; p < k; p++) distance += (mean[p]! - colours[p]!) ** 2;
    spread += distance - noise / c.decks.length;
  }
  spread = commanders.size > 0 ? spread / commanders.size : 0;
  const priorDecks = spread > 0 ? noise / spread : null;

  const byCommander = new Map<string, { identity: number; decks: number; mix: Float32Array }>();
  for (const [key, c] of commanders) {
    const mean = means.get(key)!;
    const colours = byIdentity.get(c.identity)!;
    const n = c.decks.length;
    const mix =
      priorDecks === null
        ? Float32Array.from(colours)
        : Float32Array.from(mean, (v, p) => (n * v + priorDecks * colours[p]!) / (n + priorDecks));
    byCommander.set(key, { identity: c.identity, decks: n, mix });
  }
  return { k, byCommander, byIdentity, priorDecks };
}

export interface PlanTagCounts {
  /** Per plan, the decks that put at least the dominant share on it. */
  dominatedDecks: Int32Array;
  /** Per plan, functional tag → its expected count in a deck of that plan; null for a plan with too few dominated decks. */
  counts: (Map<number, number> | null)[];
}

/**
 * What each plan needs, read from the decks it dominates: per plan, the mean count of each functional tag in decks whose
 * mixture puts at least `dominantShare` on it, each deck weighted by that share. A repeated card counts once. Counts are
 * single precision, as the cache stores them.
 */
export function planTagCounts(
  decks: readonly PlanDeck[],
  mixtures: DeckMixtures,
  tagsOf: (cardId: number) => readonly number[] | undefined,
  options: { dominantShare?: number; minDecks?: number } = {},
): PlanTagCounts {
  const { k, plans } = mixtures;
  const dominantShare = options.dominantShare ?? PLAN_DOMINANT_SHARE;
  const minDecks = options.minDecks ?? PLAN_MIN_DOMINANT_DECKS;
  const dominatedDecks = new Int32Array(k);
  const shareSums = new Float64Array(k);
  const sums = Array.from({ length: k }, () => new Map<number, number>());
  for (let d = 0; d < decks.length; d++) {
    let deckTags: Map<number, number> | null = null;
    for (let p = 0; p < k; p++) {
      const share = plans[d * k + p]!;
      if (share < dominantShare || share === 0) continue;
      deckTags ??= tagCountsOf(decks[d]!.cards, tagsOf);
      dominatedDecks[p]!++;
      shareSums[p] = shareSums[p]! + share;
      for (const [tag, n] of deckTags) sums[p]!.set(tag, (sums[p]!.get(tag) ?? 0) + share * n);
    }
  }
  const counts = sums.map((tags, p) =>
    dominatedDecks[p]! < minDecks
      ? null
      : new Map([...tags].sort((a, b) => a[0] - b[0]).map(([tag, s]) => [tag, Math.fround(s / shareSums[p]!)])),
  );
  return { dominatedDecks, counts };
}

function tagCountsOf(cards: readonly number[], tagsOf: (cardId: number) => readonly number[] | undefined) {
  const counts = new Map<number, number>();
  for (const c of new Set(cards)) for (const tag of tagsOf(c) ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return counts;
}

/** The run a plan cache was fitted for: a cache from another split would leak graded decks into the plans. */
export interface PlanSplit {
  snapshot: string;
  heldAfter: string;
  seed: number;
}

/** Everything the cache holds. No per-deck mixture. */
export interface PlanCache {
  split: PlanSplit;
  info: PlanFitInfo;
  model: PlanModel;
  commanders: CommanderMixes;
  tagCounts: PlanTagCounts;
}

type Block = Int32Array | Float32Array;
interface BlockRef {
  type: 'i32' | 'f32';
  offset: number;
  length: number;
}
interface CacheHeader {
  version: number;
  split: PlanSplit;
  info: PlanFitInfo;
  commanderKeys: string[];
  priorDecks: number | null;
  blocks: Record<string, BlockRef>;
}

/** The cache as bytes: magic, header length, a JSON header, then 4-byte-aligned typed-array blocks. */
export function serializePlans(cache: PlanCache): Uint8Array {
  const { model, commanders, tagCounts } = cache;
  const k = model.k;
  const commanderEntries = [...commanders.byCommander].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const identityEntries = [...commanders.byIdentity].sort((a, b) => a[0] - b[0]);

  const tagStart = new Int32Array(k + 1);
  tagCounts.counts.forEach((counts, p) => (tagStart[p + 1] = tagStart[p]! + (counts?.size ?? 0)));

  const blocks: Record<string, Block> = {
    planStart: model.planStart,
    planCards: model.planCards,
    planLoadings: model.planLoadings,
    vocab: model.vocab,
    identities: model.identities,
    rates: model.rates ?? new Float32Array(0),
    planNorms: model.planNorms,
    commanderIdentities: Int32Array.from(commanderEntries, ([, c]) => c.identity),
    commanderDecks: Int32Array.from(commanderEntries, ([, c]) => c.decks),
    commanderMixes: Float32Array.from(commanderEntries.flatMap(([, c]) => [...c.mix])),
    identityKeys: Int32Array.from(identityEntries, ([g]) => g),
    identityMixes: Float32Array.from(identityEntries.flatMap(([, mix]) => [...mix])),
    tagDominated: tagCounts.dominatedDecks,
    tagCounted: Int32Array.from(tagCounts.counts, (c) => (c ? 1 : 0)),
    tagStart,
    tagIds: Int32Array.from(tagCounts.counts.flatMap((c) => (c ? [...c.keys()] : []))),
    tagValues: Float32Array.from(tagCounts.counts.flatMap((c) => (c ? [...c.values()] : []))),
  };

  const refs: Record<string, BlockRef> = {};
  let offset = 0;
  for (const [name, block] of Object.entries(blocks)) {
    refs[name] = { type: block instanceof Int32Array ? 'i32' : 'f32', offset, length: block.length };
    offset += block.byteLength;
  }
  const header: CacheHeader = {
    version: CACHE_VERSION,
    split: cache.split,
    info: cache.info,
    commanderKeys: commanderEntries.map(([key]) => key),
    priorDecks: commanders.priorDecks,
    blocks: refs,
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const bodyStart = alignUp(CACHE_PREAMBLE_BYTES + headerBytes.length);
  const bytes = new Uint8Array(bodyStart + offset);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, CACHE_MAGIC, true);
  view.setUint32(BLOCK_ALIGN_BYTES, headerBytes.length, true);
  bytes.set(headerBytes, CACHE_PREAMBLE_BYTES);
  for (const [name, block] of Object.entries(blocks)) {
    bytes.set(new Uint8Array(block.buffer, block.byteOffset, block.byteLength), bodyStart + refs[name]!.offset);
  }
  return bytes;
}

/** Reads a plan cache, refusing one fitted on other split parameters than `expected`. */
export function parsePlans(bytes: Uint8Array, expected: PlanSplit): PlanCache {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < CACHE_PREAMBLE_BYTES || view.getUint32(0, true) !== CACHE_MAGIC) throw new Error('not a plan cache.');
  const headerLength = view.getUint32(BLOCK_ALIGN_BYTES, true);
  const header = JSON.parse(
    new TextDecoder().decode(bytes.subarray(CACHE_PREAMBLE_BYTES, CACHE_PREAMBLE_BYTES + headerLength)),
  ) as CacheHeader;
  if (header.version !== CACHE_VERSION) throw new Error(`plan cache version ${header.version}; this code reads ${CACHE_VERSION}.`);
  const { split } = header;
  if (split.snapshot !== expected.snapshot || split.heldAfter !== expected.heldAfter || split.seed !== expected.seed) {
    throw new Error(
      `plan cache split differs: fitted on ${split.snapshot}, held after ${split.heldAfter}, seed ${split.seed}; ` +
        `this run is ${expected.snapshot}, held after ${expected.heldAfter}, seed ${expected.seed}. Refit.`,
    );
  }

  const bodyStart = alignUp(CACHE_PREAMBLE_BYTES + headerLength);
  const block = (name: string): Block => {
    const ref = header.blocks[name];
    if (!ref) throw new Error(`plan cache is missing ${name}.`);
    const start = bodyStart + ref.offset;
    // A copy, aligned whatever the input's offset: a Node Buffer's slice is a view of its shared pool, not a copy.
    const copy = new Uint8Array(bytes.subarray(start, start + ref.length * BLOCK_ALIGN_BYTES)).buffer;
    return ref.type === 'i32' ? new Int32Array(copy) : new Float32Array(copy);
  };
  const ints = (name: string) => block(name) as Int32Array;
  const floats = (name: string) => block(name) as Float32Array;

  const k = header.info.k;
  const model = buildPlanModel(
    k,
    ints('planStart'),
    ints('planCards'),
    floats('planLoadings'),
    ints('vocab'),
    ints('identities'),
    header.info.background ? floats('rates') : null,
    floats('planNorms'),
  );

  const commanderIdentities = ints('commanderIdentities');
  const commanderDecks = ints('commanderDecks');
  const commanderMixValues = floats('commanderMixes');
  const byCommander = new Map(
    header.commanderKeys.map((key, i) => [
      key,
      { identity: commanderIdentities[i]!, decks: commanderDecks[i]!, mix: commanderMixValues.slice(i * k, (i + 1) * k) },
    ]),
  );
  const identityMixValues = floats('identityMixes');
  const byIdentity = new Map([...ints('identityKeys')].map((g, i) => [g, identityMixValues.slice(i * k, (i + 1) * k)]));

  const tagCounted = ints('tagCounted');
  const tagStart = ints('tagStart');
  const tagIds = ints('tagIds');
  const tagValues = floats('tagValues');
  const counts = Array.from({ length: k }, (_, p) => {
    if (tagCounted[p] === 0) return null;
    const tags = new Map<number, number>();
    for (let i = tagStart[p]!; i < tagStart[p + 1]!; i++) tags.set(tagIds[i]!, tagValues[i]!);
    return tags;
  });

  return {
    split,
    info: header.info,
    model,
    commanders: { k, byCommander, byIdentity, priorDecks: header.priorDecks },
    tagCounts: { dominatedDecks: ints('tagDominated'), counts },
  };
}

const alignUp = (n: number) => Math.ceil(n / BLOCK_ALIGN_BYTES) * BLOCK_ALIGN_BYTES;
