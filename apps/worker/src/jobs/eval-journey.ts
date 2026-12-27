import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Bracket, CorpusEvidence, SwapMatch } from '@mtg/core/contract';
import { DEFAULT_SWAP_LIMIT, swapDeal } from '@mtg/core/journey';
import {
  bootstrapMean,
  commanderPlayRates,
  couldHaveRun,
  rankSwaps,
  sample,
  seededRandom,
  SWAP_POOL_SIZE,
  type Interval,
  type ScoringConfig,
  type SwapPool,
  type SwapPoolCandidate,
} from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { DATA_DIR } from '../lib/config';
import type { Sql } from '../lib/db';
import { EasePool } from '../lib/ease-pool';
import {
  evalEaseContext,
  evalEaseModels,
  nearCopies,
  newEaseCoverage,
  reportEaseCoverage,
  type EaseCoverage,
  type EvalEaseModel,
} from './eval-ease';
import {
  aggregate,
  buildTraining,
  contextFor,
  eligibleCandidate,
  estimateDeck,
  groupBy,
  mean,
  repairDeck,
  seedFor,
  setModel,
  startClock,
  timings,
  trainingPairs,
  type Data,
  type EvalDeck,
  type RepairGrade,
  type SetModel,
  type Settings,
} from './eval-holdout';

/**
 * `eval:ranker --journey` (T125 Task 7b): does EASE help the two steps a complete 100-card deck runs, Swap and Fix?
 *
 * **Swap.** For a held-out deck card Y, a stand-in X takes its place: the card closest to Y by the app's tag similarity
 * (`card_substitutes`) that the deck doesn't run, its commanders' colours allow and was printed by the deck's month.
 * X's swap pool is read the way the app reads it (`serving_swap_candidates`, rungs and all), from the local database
 * (the snapshot holds no substitutes); its cards keep only what was printed by the deck's month, with play rates from
 * the base decks. The pool is ranked by today's `rankSwaps` and by the arms below, each keeping the ladder's rung order
 * and the same cards; the answer is Y. EASE scores from the deck without X (Y's deck minus Y), with near copies of the
 * graded deck downdated out. The learned rows rank the list on their own; EASE alone is a control.
 *
 * **Fix.** The repair check (`repairDeck`, T085): some role cards go out for basic lands and Fix plans its moves, its
 * adds ranked by the blend (as the app's Fix ranks them), the v2 row, or the v4 row (v2 + EASE).
 *
 * Graded: held-out player decks including commanders below the own-model floor, using exact-colour fallback.
 */

/** Graded decks: as many as the rebuild test grades, a few-point interval over commanders. */
const JOURNEY_DECKS = 2000;
/** Swap cases per graded deck: different deck cards, so a deck counts for more than one target. */
const SWAP_CASES_PER_DECK = 2;
/** Substitutes of Y read to find its stand-in: the closest few are almost always enough. */
const STAND_IN_DEPTH = 40;
/** Pool reads in flight at once: the local database's connection pool. */
const POOL_READS_IN_FLIGHT = 4;
/** A pool read takes about 100 ms; a progress line every this many. */
const PROGRESS_EVERY_READS = 500;
/**
 * Deck stats lines off after Fix's moves that an arm may add on average, per deck, before Fix's rule fails it: below
 * this the rise is noise (owner, 2026-12-10, after top 50 failed on a rise under 0.005 a deck that rounds to zero).
 */
const FIX_LINES_OFF_TOLERANCE = 0.005;
/** Commanders whose EASE models are fitted ahead of the one being graded, per pool worker: keeps every worker busy. */
const EASE_LOOKAHEAD_PER_WORKER = 2;
/** Decks between progress lines. */
const PROGRESS_EVERY_DECKS = 100;
const SAMPLE_SALT = 'journey-sample';
const CASE_SALT = 'journey-swap';

/**
 * The journey's graded sample: `count` held-out decks drawn by seed. `minBaseDecks` keeps only commanders with that many
 * base decks: 0 today; the runs of 2026-12-10 drew with the v4 row's own-model floor (`--sample-out --sample-min`).
 */
export function journeySample(
  heldOut: readonly EvalDeck[],
  baseDecks: (key: string) => number,
  seed: number,
  count: number = JOURNEY_DECKS,
  minBaseDecks = 0,
): { eligible: EvalDeck[]; graded: EvalDeck[] } {
  const eligible = minBaseDecks > 0 ? heldOut.filter((d) => baseDecks(d.key) >= minBaseDecks) : [...heldOut];
  return { eligible, graded: sample(eligible, count, seededRandom(seedFor(seed, SAMPLE_SALT, 'graded'))) };
}
/** The rung order the app's ladder lists (`SWAP_RUNGS` in rank.ts). */
const RUNG_ORDER: readonly SwapMatch[] = ['tags', 'role', 'slot'];
/** serving_swap_candidates' rung numbers. */
const RUNG_OF: Record<number, SwapMatch> = { 1: 'tags', 2: 'role', 3: 'slot' };
/** Hits counted at these list positions. */
const HIT_AT = [1, 3] as const;
/** The arm the app's Swap ranks by, which its lead rule is applied to. */
const LIVE_SWAP_ARM = 'v4';

// ---------------------------------------------------------------------------------------------------------------------
// Helpers (pure, tested)

/**
 * Y's stand-in: the first of Y's substitutes, closest first, that `ok` allows and that is at least `floor` alike (the
 * tags rung's floor: a looser card wasn't found by its tags). Null when none is.
 */
export function pickStandIn(
  substitutes: readonly { cardId: number; similarity: number }[],
  ok: (cardId: number) => boolean,
  floor: number,
): { cardId: number; similarity: number } | null {
  for (const s of substitutes) {
    if (s.similarity < floor) return null;
    if (ok(s.cardId)) return s;
  }
  return null;
}

/** A listed swap suggestion: its card, rung and today's position. */
export interface Listed {
  id: number;
  rung: SwapMatch;
}

/** The list in another arm's order: each rung in the ladder's order, best score first, today's order on a tie. */
export function rerank(listed: readonly Listed[], score: (id: number) => number): number[] {
  return listed
    .map((l, i) => ({ ...l, i, s: score(l.id), r: RUNG_ORDER.indexOf(l.rung) }))
    .sort((a, b) => a.r - b.r || b.s - a.s || a.i - b.i)
    .map((l) => l.id);
}

/** The answer's 1-based position in an order; null when the order doesn't hold it. */
export function positionOf(order: readonly number[], answer: number): number | null {
  const i = order.indexOf(answer);
  return i < 0 ? null : i + 1;
}

/** A swap case's grade in one arm: hit at each HIT_AT and the answer's position. */
export interface SwapGrade {
  hits: number[];
  position: number;
}

export function swapGrade(position: number): SwapGrade {
  return { hits: HIT_AT.map((k) => (position <= k ? 1 : 0)), position };
}

/** A replacement in the order Swap lists it, with the play rate shown with it. */
export interface ShownCard {
  id: number;
  corpus: CorpusEvidence | null;
}

/** A case as the Swap step deals it: its list as ranked, and with the lead rule. */
export interface LeadGrade {
  /** Whether the card is dealt a pair at all. */
  dealt: boolean;
  /** Whether the rule put another replacement first. */
  moved: boolean;
  /** The answer at each HIT_AT with the rule; a card dealt nothing hits none. */
  hits: number[];
  /** The same without it. */
  plainHits: number[];
  /** Whether the list holds the answer at all, dealt or not. */
  listed: boolean;
}

/**
 * The lead rule (`swapDeal`, the app's own) on the replacements the app shows for the card going out: `shown` in ranked
 * order, `target` that card's play rate, `answer` the card the player ran.
 */
export function leadGrade(shown: readonly ShownCard[], target: CorpusEvidence | null, answer: number): LeadGrade {
  const hitsIn = (order: readonly number[]) => {
    const at = positionOf(order, answer);
    return HIT_AT.map((k) => (at !== null && at <= k ? 1 : 0));
  };
  const plain = shown.map((c) => c.id);
  const dealt = swapDeal(target, shown);
  return {
    dealt: dealt !== null,
    moved: dealt !== null && dealt[0]!.id !== plain[0],
    hits: hitsIn(dealt?.map((c) => c.id) ?? []),
    plainHits: hitsIn(plain),
    listed: plain.includes(answer),
  };
}

/** One step's verdict: go when the primary metric's interval is above 0 and no guard's mean moves the wrong way. */
export function stepVerdict(primary: Interval, guards: readonly { name: string; worse: boolean }[]): { go: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (primary.low <= 0) reasons.push('the primary gain is not clear of 0');
  for (const g of guards) if (g.worse) reasons.push(`${g.name} got worse`);
  return { go: reasons.length === 0, reasons };
}

// ---------------------------------------------------------------------------------------------------------------------
// The run

export interface JourneyInput {
  data: Data;
  brackets: BracketData;
  base: readonly EvalDeck[];
  /** TopDeck's decks on the base side: the rates' cedh group (T139). */
  topdeckBase: readonly EvalDeck[];
  heldOut: readonly EvalDeck[];
  settings: Settings;
  /** The blend: the snapshot's scoring without a learned row. */
  blendScoring: ScoringConfig;
  /** The snapshot's scoring with the live v2 row folded in. */
  v2Scoring: ScoringConfig;
  /** The scoring with the v4 row (v2 + EASE) folded in. */
  v4Scoring: ScoringConfig;
  /**
   * A v4 row fitted on EASE pruned to each card's top `links` links (T125 Task 9, `--ease-row-pruned`): graded as its own
   * arm in Swap and Fix, its EASE input pruned the same way. Null leaves the arm out.
   */
  pruned: { links: number; scoring: ScoringConfig } | null;
  /** The quantile a card outside the EASE model reads (`--ease-neutral`, 0.9 for the v4 row). */
  easeNeutral: number;
  /** The local database, for the swap pools (`card_substitutes`, `serving_swap_candidates`). */
  sql: Sql;
  nearDuplicate: number;
  final: boolean;
  describe: string;
  decks?: number;
  /** The swap arm the development half chose (`--swap-pick`): the final half's verdict reads it. */
  swapPick?: string | null;
  /** The Fix arm the development half chose (`--fix-pick`). */
  fixPick?: string | null;
}

const SWAP_ARMS = {
  today: "today's swap blend",
  easeAlone: 'EASE alone (control)',
  v2: 'v2 row (no EASE, control)',
  v4: 'v4 row (v2 + EASE)',
  v4Pruned: 'v4 row on pruned EASE (top links)',
} as const;
type SwapArm = keyof typeof SWAP_ARMS;
const SWAP_EASE_ARMS = ['v4', 'v4Pruned'] as const satisfies readonly SwapArm[];
/** The arms a run grades: every one, less the pruned row when there is none. */
const swapArmsOf = (input: JourneyInput) => (Object.keys(SWAP_ARMS) as SwapArm[]).filter((a) => a !== 'v4Pruned' || input.pruned !== null);

const FIX_ARMS = {
  blend: "blend (today's Fix)",
  v2: 'v2 row',
  v4: 'v4 row (v2 + EASE)',
  v4Pruned: 'v4 row on pruned EASE (top links)',
} as const;
type FixArm = keyof typeof FIX_ARMS;
const fixArmsOf = (input: JourneyInput) => (Object.keys(FIX_ARMS) as FixArm[]).filter((a) => a !== 'v4Pruned' || input.pruned !== null);
/** The arms whose EASE part is checked against the v2 row. */
const V4_ARMS: ReadonlySet<string> = new Set(['v4', 'v4Pruned']);

/** A swap case before grading: the deck, Y, its stand-in X and X's pool as the local database read it (snapshot ids). */
interface SwapCase {
  deck: EvalDeck;
  answer: number;
  standIn: number;
  similarity: number;
  pool: { cardId: number; tagSimilarity: number; stapleScore: number; functionalTwin: boolean; rung: SwapMatch }[];
}

/** Runs the journey test and writes `journey-<time>.md` under MTG_DATA_DIR/reports; returns the report's path. */
export async function runJourney(input: JourneyInput): Promise<string> {
  const pool = new EasePool();
  try {
    return await journey(input, pool);
  } finally {
    await pool.close();
  }
}

async function journey(input: JourneyInput, pool: EasePool): Promise<string> {
  const { data, brackets, base, heldOut, settings, sql } = input;
  const e = settings.eval;
  const clock = startClock();
  const v4 = input.v4Scoring.learned;
  if (v4?.version !== 4) throw new Error('eval:ranker --journey: --ease-row is not a version 4 (v2 + EASE) row.');
  if (input.v2Scoring.learned?.version !== 2) throw new Error('eval:ranker --journey: the snapshot has no v2 learned row.');
  const easeParams = v4.ease;

  const training = clock.time('rates', () => buildTraining(aggregate(base, data, brackets, input.topdeckBase), data));
  const trainingDecks = groupBy(base, (d) => d.key);
  training.pairs = clock.time('pairs', () => trainingPairs(base, trainingDecks, data, settings.pairs));
  const { eligible, graded } = journeySample(heldOut, () => 0, e.seed, input.decks ?? JOURNEY_DECKS);
  console.log(`eval:ranker --journey: ${graded.length} decks graded of ${eligible.length} eligible (${heldOut.length} held out).`);

  const poolsFrom = performance.now();
  const cases = await readSwapCases(graded, input);
  clock.ms['swap pools'] = performance.now() - poolsFrom;
  const casesByDeck = groupBy(cases, (c) => c.deck.id);

  const swapRows: { key: string; grades: Partial<Record<SwapArm, SwapGrade>> | null; lead: LeadGrade | null }[] = [];
  const fixRows: { key: string; grades: Partial<Record<FixArm, RepairGrade>> & Record<'blend' | 'v2', RepairGrade> }[] = [];
  const swapReads = { v4: newEaseCoverage(), pruned: newEaseCoverage() };
  const fixReads = { v4: newEaseCoverage(), pruned: newEaseCoverage() };
  let easeModels = 0;
  let nearCopiesRemoved = 0;
  let fallbackDecks = 0;
  let modelFreeDecks = 0;
  const counted = new WeakSet<EvalEaseModel>();
  const groups = [...groupBy(graded, (d) => d.key)];
  const lookahead = Math.max(1, pool.size * EASE_LOOKAHEAD_PER_WORKER);
  const fitting = new Map<string, Promise<EvalEaseModel | null>>();
  const fitFor = evalEaseModels(pool, trainingDecks, { ...easeParams, lambdaShare: easeParams.ridgeShare });
  const gradingFrom = performance.now();
  let done = 0;
  for (let k = 0; k < groups.length; k++) {
    for (let ahead = k; ahead < Math.min(groups.length, k + lookahead); ahead++) {
      const [next, nextDecks] = groups[ahead]!;
      if (!fitting.has(next)) fitting.set(next, fitFor(next, nextDecks[0]!.identity));
    }
    const [key, group] = groups[k]!;
    const model = await fitting.get(key)!;
    fitting.delete(key);
    if (model && !counted.has(model)) {
      counted.add(model);
      easeModels++;
    }
    if (model?.colour) fallbackDecks += group.length;
    if (!model) modelFreeDecks += group.length;
    const set = setModel(group[0]?.commanderIds ?? [], training, settings, data);
    for (const deck of group) {
      const removed = model ? nearCopies(model.copies, deck.cardIds, input.nearDuplicate) : [];
      nearCopiesRemoved += removed.length;
      for (const c of casesByDeck.get(deck.id) ?? []) {
        const got = gradeSwap(c, set, model, removed, input, swapReads);
        swapRows.push({ key, grades: got?.grades ?? null, lead: got?.lead ?? null });
      }
      const fix = gradeFix(deck, set, model, removed, input, fixReads);
      if (fix) fixRows.push({ key, grades: fix });
      if (++done % PROGRESS_EVERY_DECKS === 0) console.log(`eval:ranker --journey: ${done} of ${graded.length} decks graded.`);
    }
  }
  clock.ms.grading = (clock.ms.grading ?? 0) + performance.now() - gradingFrom;

  const lines = report(input, {
    graded: graded.length,
    eligible: eligible.length,
    cases,
    swapRows,
    fixRows,
    easeModels,
    nearCopiesRemoved,
    fallbackDecks,
    modelFreeDecks,
  });
  lines.push('', reportEaseCoverage('Swap', swapReads.v4), reportEaseCoverage('Fix', fixReads.v4));
  if (input.pruned) lines.push(reportEaseCoverage('Pruned Swap', swapReads.pruned), reportEaseCoverage('Pruned Fix', fixReads.pruned));
  lines.push('', `Time: ${timings(clock.ms)}.`, '');
  const text = lines.join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `journey-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(file, text);
  console.log(text);
  return file;
}

/**
 * Every graded deck's swap cases: up to SWAP_CASES_PER_DECK nonland cards Y (in a seeded order) with a stand-in, and the
 * stand-in's pool. Local ids map to the snapshot's through oracle ids.
 */
async function readSwapCases(graded: readonly EvalDeck[], input: JourneyInput): Promise<SwapCase[]> {
  const { data, sql, blendScoring } = input;
  const byOracle = new Map([...data.cards].map(([id, c]) => [c.summary.oracleId as string, id]));
  const localRows = await sql<{ id: number; oracle_id: string }[]>`select id, oracle_id::text from public.cards`;
  const toSnapshot = new Map<number, number>();
  const toLocal = new Map<number, number>();
  for (const r of localRows) {
    const id = byOracle.get(r.oracle_id);
    if (id === undefined) continue;
    toSnapshot.set(r.id, id);
    toLocal.set(id, r.id);
  }
  const substitutes = new Map<number, Promise<{ cardId: number; similarity: number }[]>>();
  const substitutesOf = (y: number) => {
    let s = substitutes.get(y);
    if (!s) {
      const local = toLocal.get(y);
      s =
        local === undefined
          ? Promise.resolve([])
          : sql<{ substitute_id: number; tag_similarity: number }[]>`
              select substitute_id, tag_similarity from public.card_substitutes
              where card_id = ${local} order by tag_similarity desc, substitute_id limit ${STAND_IN_DEPTH}
            `.then((rows) =>
              rows.flatMap((r) => {
                const id = toSnapshot.get(r.substitute_id);
                return id === undefined ? [] : [{ cardId: id, similarity: r.tag_similarity }];
              }),
            );
      substitutes.set(y, s);
    }
    return s;
  };

  const jobs = graded.map((deck) => async (): Promise<SwapCase[]> => {
    const mask = deck.identity;
    const inDeck = new Set([...deck.commanderIds, ...deck.cardIds]);
    const printed = (id: number) => couldHaveRun(data.facts.get(id)?.releaseMonth ?? null, deck.month);
    const order = sample(
      deck.cardIds.filter((id) => data.nonland.has(id)),
      deck.cardIds.length,
      seededRandom(seedFor(input.settings.eval.seed, CASE_SALT, deck.id)),
    );
    const out: SwapCase[] = [];
    for (const y of order) {
      if (out.length >= SWAP_CASES_PER_DECK) break;
      const standIn = pickStandIn(
        await substitutesOf(y),
        (id) => !inDeck.has(id) && data.nonland.has(id) && eligibleCandidate(data.cards.get(id), mask) && printed(id),
        blendScoring.swap.tagSimilarityFloor,
      );
      if (!standIn) continue;
      const exclude = [...deck.commanderIds, ...deck.cardIds.filter((id) => id !== y)].flatMap((id) => {
        const local = toLocal.get(id);
        return local === undefined ? [] : [local];
      });
      const commanders = deck.commanderIds.flatMap((id) => {
        const local = toLocal.get(id);
        return local === undefined ? [] : [local];
      });
      const rows = await sql<
        { card_id: number; tag_similarity: number; staple_score: number; is_functional_twin: boolean; rung: number }[]
      >`
        select (s.card).card_id as card_id, s.tag_similarity, s.staple_score, s.is_functional_twin, s.rung
        from public.serving_swap_candidates(
          ${toLocal.get(standIn.cardId)!}::int, ${commanders}::int[], ${exclude}::int[], true, null, ${SWAP_POOL_SIZE}::int, null
        ) s
      `;
      out.push({
        deck,
        answer: y,
        standIn: standIn.cardId,
        similarity: standIn.similarity,
        pool: rows.flatMap((r) => {
          const id = toSnapshot.get(r.card_id);
          // Only what the deck could have run in its month (T120), as every other test deals its pool.
          if (id === undefined || !data.cards.has(id) || !printed(id)) return [];
          return [
            {
              cardId: id,
              tagSimilarity: r.tag_similarity,
              stapleScore: r.staple_score,
              functionalTwin: r.is_functional_twin,
              rung: RUNG_OF[r.rung] ?? 'slot',
            },
          ];
        }),
      });
    }
    return out;
  });

  const cases: SwapCase[] = [];
  let next = 0;
  let reads = 0;
  await Promise.all(
    Array.from({ length: POOL_READS_IN_FLIGHT }, async () => {
      while (next < jobs.length) {
        const got = await jobs[next++]!();
        cases.push(...got);
        reads += got.length;
        if (got.length > 0 && reads % PROGRESS_EVERY_READS < got.length) console.log(`eval:ranker --journey: ${reads} swap pools read.`);
      }
    }),
  );
  // Workers finish out of order: put the cases back in deck order, so a run reads the same as the last.
  const at = new Map(graded.map((d, i) => [d.id, i]));
  return cases.sort((a, b) => at.get(a.deck.id)! - at.get(b.deck.id)! || a.answer - b.answer);
}

function easeSettings(scoring: ScoringConfig, fallbackNeutral: number): { links: number | null; neutral: number } {
  const ease = scoring.learned?.version === 4 ? scoring.learned.ease : null;
  return { links: ease?.links ?? null, neutral: ease?.neutralQuantile ?? fallbackNeutral };
}

/** A case graded in every swap arm; null when Y isn't on X's list (no arm can find it there). */
function gradeSwap(
  c: SwapCase,
  set: SetModel,
  model: EvalEaseModel | null,
  removed: readonly (readonly number[])[],
  input: JourneyInput,
  coverage: { v4: EaseCoverage; pruned: EaseCoverage },
): { grades: Partial<Record<SwapArm, SwapGrade>>; lead: LeadGrade } | null {
  const { data, brackets, blendScoring } = input;
  const target = data.cards.get(c.standIn)!;
  const swapped = [...c.deck.cardIds.filter((id) => id !== c.answer), c.standIn];
  const bracket: Bracket = estimateDeck({ ...c.deck, cardIds: swapped }, data, brackets);
  const context = contextFor(c.deck, swapped, bracket);
  const candidates: SwapPoolCandidate[] = c.pool.map((p) => ({
    cardId: p.cardId,
    card: data.cards.get(p.cardId)!,
    tagSimilarity: p.tagSimilarity,
    stapleScore: data.staples.get(p.cardId) ?? p.stapleScore,
    functionalTwin: p.functionalTwin,
    match: p.rung,
    matchedTags: [],
    rates: set.rates(p.cardId),
    roles: data.roles.get(p.cardId) ?? [],
  }));
  const swapPool: SwapPool = { target, corpus: set.corpus, candidates };
  const affinity = set.affinityFor(swapped, 0, () => false);
  const ranked = rankSwaps(swapPool, { context, limit: candidates.length, ownedBoost: 0, scoring: blendScoring, affinity });
  const listed: Listed[] = ranked.suggestions.map((s) => ({ id: s.card.id as number, rung: s.match }));
  const today = listed.map((l) => l.id);
  if (positionOf(today, c.answer) === null) return null;

  // EASE from the deck without the target: X's deck minus X is Y's deck minus Y.
  const visible = c.deck.cardIds.filter((id) => id !== c.answer);
  const v4 = easeSettings(input.v4Scoring, input.easeNeutral);
  const easeFor = (scoring: ScoringConfig, links: number | null, reads?: EaseCoverage) => (ids: readonly number[]) => {
    const { neutral } = easeSettings(scoring, input.easeNeutral);
    return evalEaseContext(model, visible, ids, links, neutral, removed, reads);
  };
  const ease = easeFor(input.v4Scoring, v4.links)(today);
  const easeOrder = rerank(listed, (id) => {
    const { own, colour } = ease.input(id) ?? { own: 0, colour: 0 };
    return own + colour;
  });
  const learnedOrder = (scoring: ScoringConfig, links: number | null) =>
    rankSwaps(swapPool, {
      context,
      limit: candidates.length,
      ownedBoost: 0,
      scoring,
      affinity,
      learned: scoring.learned ?? null,
      month: c.deck.month,
      ...(scoring.learned?.version === 4
        ? { easeFor: easeFor(scoring, links, scoring === input.v4Scoring ? coverage.v4 : coverage.pruned) }
        : {}),
    }).suggestions.map((suggestion) => suggestion.card.id as number);

  const orders: Partial<Record<SwapArm, number[]>> = {
    today,
    easeAlone: easeOrder,
    v2: learnedOrder(input.v2Scoring, null),
    v4: learnedOrder(input.v4Scoring, v4.links),
    ...(input.pruned ? { v4Pruned: learnedOrder(input.pruned.scoring, input.pruned.links) } : {}),
  };
  // The stand-in is the card going out: its rate is read as the app reads a cut's, from the commander's own decks.
  const outgoing = commanderPlayRates(new Map([[c.standIn, set.rates(c.standIn)]]), c.standIn, set.corpus)?.evidence ?? null;
  const shown = orders[LIVE_SWAP_ARM]!.slice(0, DEFAULT_SWAP_LIMIT).map((id) => ({ id, corpus: set.rates(id).evidence }));
  return {
    grades: Object.fromEntries(Object.entries(orders).map(([arm, order]) => [arm, swapGrade(positionOf(order, c.answer)!)])),
    lead: leadGrade(shown, outgoing, c.answer),
  };
}

/** The repair check under each Fix arm; null for a deck it can't damage. */
function gradeFix(
  deck: EvalDeck,
  set: SetModel,
  model: EvalEaseModel | null,
  removed: readonly (readonly number[])[],
  input: JourneyInput,
  coverage: { v4: EaseCoverage; pruned: EaseCoverage },
): (Partial<Record<FixArm, RepairGrade>> & Record<'blend' | 'v2', RepairGrade>) | null {
  const { data, brackets, settings } = input;
  const v4 = easeSettings(input.v4Scoring, input.easeNeutral);
  const easeFor = (scoring: ScoringConfig, links: number | null) => (visible: readonly number[], candidates: readonly number[]) => {
    const { neutral } = easeSettings(scoring, input.easeNeutral);
    return evalEaseContext(
      model,
      visible,
      candidates,
      links,
      neutral,
      removed,
      scoring === input.v4Scoring ? coverage.v4 : coverage.pruned,
    );
  };
  const blend = repairDeck(deck, set, { ...settings, scoring: input.blendScoring }, data, brackets);
  if (!blend) return null;
  return {
    blend,
    v2: repairDeck(deck, set, { ...settings, scoring: input.v2Scoring }, data, brackets)!,
    v4: repairDeck(deck, set, { ...settings, scoring: input.v4Scoring }, data, brackets, easeFor(input.v4Scoring, v4.links))!,
    ...(input.pruned
      ? {
          v4Pruned: repairDeck(
            deck,
            set,
            { ...settings, scoring: input.pruned.scoring },
            data,
            brackets,
            easeFor(input.pruned.scoring, input.pruned.links),
          )!,
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The report

const points = (i: Interval) => {
  const f = (n: number) => `${n >= 0 ? '+' : ''}${(n * 100).toFixed(1)}`;
  return `${f(i.mean)} (${f(i.low)} to ${f(i.high)})`;
};
const signed = (i: Interval) => {
  const f = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(4)}`;
  return `${f(i.mean)} (${f(i.low)} to ${f(i.high)})`;
};

/** Per commander, the mean of `value` over its rows; then each arm's per-commander difference from the reference's. */
function pairedOverCommanders<R extends { key: string }>(
  rows: readonly R[],
  value: (row: R) => number,
  reference: (row: R) => number,
  e: Settings['eval'],
): Interval {
  const byKey = groupBy(rows, (r) => r.key);
  const diffs = [...byKey.values()].map((g) => mean(g.map(value)) - mean(g.map(reference)));
  return bootstrapMean(diffs, e.bootstrapResamples, e.seed);
}

function report(
  input: JourneyInput,
  r: {
    graded: number;
    eligible: number;
    cases: readonly SwapCase[];
    swapRows: readonly { key: string; grades: Partial<Record<SwapArm, SwapGrade>> | null; lead: LeadGrade | null }[];
    fixRows: readonly { key: string; grades: Partial<Record<FixArm, RepairGrade>> & Record<'blend' | 'v2', RepairGrade> }[];
    easeModels: number;
    nearCopiesRemoved: number;
    fallbackDecks: number;
    modelFreeDecks: number;
  },
): string[] {
  const e = input.settings.eval;
  const half = input.final ? 'final' : 'development';
  const preview = input.final ? '' : ': a preview; the final half decides';
  const lines: string[] = [
    `# Journey test: EASE in Swap and Fix (T125 Task 7b, ${half} half)`,
    '',
    `${input.describe} Graded: ${r.graded} held-out player decks of the ${half} half (of ${r.eligible}); ` +
      `${r.fallbackDecks} used a colour fallback, ${r.modelFreeDecks} had no model. ${r.easeModels} packed EASE models over the base decks; ` +
      `${r.nearCopiesRemoved} near copies (Jaccard ${input.nearDuplicate}) downdated out. ` +
      (input.pruned
        ? ` "${SWAP_ARMS.v4Pruned}" is a v4 row fitted on EASE pruned to each card's top ${input.pruned.links} links ` +
          `(${input.pruned.scoring.learned?.fittedOn ?? 'no fit note'}), its EASE input pruned the same way after the downdates.`
        : ''),
    '',
  ];

  // Swap
  const covered = r.swapRows.filter((s): s is typeof s & { grades: Partial<Record<SwapArm, SwapGrade>> } => s.grades !== null);
  lines.push(
    `## Swap${preview}`,
    '',
    `${r.cases.length} cases (up to ${SWAP_CASES_PER_DECK} per deck): Y a nonland deck card, its stand-in X the closest card by the app's ` +
      `tag similarity (at least ${input.blendScoring.swap.tagSimilarityFloor}) that the deck doesn't run, its colours allow and was printed by ` +
      `the deck's month; X's pool read by \`serving_swap_candidates\` (${SWAP_POOL_SIZE} per rung) on the local database, kept to cards printed by ` +
      `the deck's month, play rates from the base decks. Y is on today's list in ${covered.length} cases ` +
      `(${((covered.length / Math.max(1, r.swapRows.length)) * 100).toFixed(1)}%), the cases graded; every arm ranks that same list, rung by rung. ` +
      `Mean list length ${mean(r.cases.map((c) => c.pool.length)).toFixed(1)} cards read. Differences are paired over ` +
      `${new Set(covered.map((s) => s.key)).size} commanders (bootstrap 95% interval).`,
    '',
    "| Arm | Hit@1 | Hit@3 | Y's mean position | Hit@1 vs today (points) | Hit@3 vs today | Position vs today | Hit@1 vs v2 row |",
    '|---|---|---|---|---|---|---|---|',
  );
  const hit = (arm: SwapArm, k: number) => (s: (typeof covered)[number]) => s.grades[arm]!.hits[k]!;
  const position = (arm: SwapArm) => (s: (typeof covered)[number]) => s.grades[arm]!.position;
  const swapDiffs = new Map<SwapArm, { hit1: Interval; hit3: Interval; position: Interval; overV2: Interval }>();
  for (const arm of swapArmsOf(input)) {
    const d = {
      hit1: pairedOverCommanders(covered, hit(arm, 0), hit('today', 0), e),
      hit3: pairedOverCommanders(covered, hit(arm, 1), hit('today', 1), e),
      position: pairedOverCommanders(covered, position(arm), position('today'), e),
      overV2: pairedOverCommanders(covered, hit(arm, 0), hit('v2', 0), e),
    };
    swapDiffs.set(arm, d);
    lines.push(
      `| ${SWAP_ARMS[arm]} | ${(mean(covered.map(hit(arm, 0))) * 100).toFixed(1)}% | ${(mean(covered.map(hit(arm, 1))) * 100).toFixed(1)}% | ` +
        `${mean(covered.map(position(arm))).toFixed(2)} | ${arm === 'today' ? '' : points(d.hit1)} | ${arm === 'today' ? '' : points(d.hit3)} | ` +
        `${arm === 'today' ? '' : signed(d.position)} | ${V4_ARMS.has(arm) ? points(d.overV2) : ''} |`,
    );
  }
  const swapVerdictOf = (arm: SwapArm) => {
    const d = swapDiffs.get(arm)!;
    return stepVerdict(d.hit1, [
      { name: 'hit@3', worse: d.hit3.mean < 0 },
      { name: "Y's mean position", worse: d.position.mean > 0 },
      ...(V4_ARMS.has(arm) ? [{ name: "EASE's own part (hit@1 against the v2 row)", worse: d.overV2.mean < 0 }] : []),
    ]);
  };
  lines.push(
    '',
    `The rule (frozen before the final half): an EASE arm goes when its hit@1 gain over today's has an interval above 0 and neither hit@3 ` +
      `nor Y's mean position moves the wrong way on average; the v4 row also needs hit@1 at least the v2 row's on average (else the gain ` +
      `is the learned row's, not EASE's). The development ` +
      `half picks the EASE arm with the largest hit@1 gain among those that go; the final half grades that one (\`--swap-pick\`).`,
    '',
  );
  const swapCandidates: readonly SwapArm[] =
    input.final && input.swapPick ? [input.swapPick as SwapArm] : SWAP_EASE_ARMS.filter((a) => a !== 'v4Pruned' || input.pruned);
  for (const arm of swapCandidates) {
    if (!(arm in SWAP_ARMS)) throw new Error(`--swap-pick: ${arm} is not a swap arm (${Object.keys(SWAP_ARMS).join(', ')}).`);
    const v = swapVerdictOf(arm);
    lines.push(`- ${SWAP_ARMS[arm]} (\`${arm}\`): **${v.go ? 'go' : 'no-go'}**${v.go ? '' : `: ${v.reasons.join('; ')}`}.`);
  }
  const swapGo = swapCandidates
    .filter((a) => swapVerdictOf(a).go)
    .sort((a, b) => swapDiffs.get(b)!.hit1.mean - swapDiffs.get(a)!.hit1.mean);
  if (input.pruned)
    lines.push(
      '',
      `Pruned against full, paired over commanders: hit@1 ${points(pairedOverCommanders(covered, hit('v4Pruned', 0), hit('v4', 0), e))}, ` +
        `hit@3 ${points(pairedOverCommanders(covered, hit('v4Pruned', 1), hit('v4', 1), e))} (${SWAP_ARMS.v4Pruned} minus ${SWAP_ARMS.v4}).`,
    );
  lines.push(
    '',
    `**Swap verdict (${half} half): ${swapGo.length > 0 ? `go, ${SWAP_ARMS[swapGo[0]!]} (\`${swapGo[0]}\`)` : 'no-go'}.**`,
    '',
  );

  // Swap's lead rule, on the live arm's list as the app shows it.
  const led = r.swapRows.filter((s): s is typeof s & { lead: LeadGrade } => s.lead !== null);
  const share = (of: readonly unknown[], all: number) => `${((of.length / Math.max(1, all)) * 100).toFixed(1)}%`;
  const dealt = led.filter((s) => s.lead.dealt);
  const dropped = led.filter((s) => !s.lead.dealt);
  lines.push(
    `## Swap's lead rule${preview}`,
    '',
    `The app's rule (\`swapDeal\`) on the first ${DEFAULT_SWAP_LIMIT} of ${SWAP_ARMS[LIVE_SWAP_ARM]}'s list, the ${led.length} cases above: ` +
      `a replacement the commander's decks play clearly less than the card going out (here the stand-in) never leads, and a card ` +
      `with none to lead is dealt nothing. Dealt: ${share(dealt, led.length)}. Another card leads: ${share(
        dealt.filter((s) => s.lead.moved),
        dealt.length,
      )} of those. Of the cards dealt nothing, Y was on the list for ${share(
        dropped.filter((s) => s.lead.listed),
        dropped.length,
      )} and led it for ${share(
        dropped.filter((s) => s.lead.plainHits[0] === 1),
        dropped.length,
      )}. Report only: the rule orders a list, it ranks nothing.`,
    '',
    '| Cases | Arm | Hit@1 | Hit@3 | Hit@1 vs as ranked (points) | Hit@3 vs as ranked |',
    '|---|---|---|---|---|---|',
  );
  for (const [name, rows] of [
    ['All (dealt nothing is a miss)', led],
    ['Dealt a pair', dealt],
  ] as const) {
    if (rows.length === 0) continue;
    const rate = (pick: (g: LeadGrade) => number) => `${(mean(rows.map((s) => pick(s.lead))) * 100).toFixed(1)}%`;
    const diff = (k: number) =>
      points(
        pairedOverCommanders(
          rows,
          (s) => s.lead.hits[k]!,
          (s) => s.lead.plainHits[k]!,
          e,
        ),
      );
    lines.push(
      `| ${name} | as ranked | ${rate((g) => g.plainHits[0]!)} | ${rate((g) => g.plainHits[1]!)} | | |`,
      `| ${name} | with the rule | ${rate((g) => g.hits[0]!)} | ${rate((g) => g.hits[1]!)} | ${diff(0)} | ${diff(1)} |`,
    );
  }
  lines.push('');

  // Fix
  lines.push(
    `## Fix${preview}`,
    '',
    `The repair check on ${r.fixRows.length} full decks (of the graded ${r.graded}): role cards out for basic lands, then Fix's moves with its ` +
      `adds ranked by each arm and the deck's cards by cut score, as the app pairs them. *Came back*: the share of the removed cards Fix brought back. ` +
      `*Lines off*: Deck stats lines not OK after the moves (before the damage ${mean(r.fixRows.map((f) => f.grades.blend.offBefore)).toFixed(2)}, ` +
      `damaged ${mean(r.fixRows.map((f) => f.grades.blend.offDamaged)).toFixed(2)}). Differences paired over ` +
      `${new Set(r.fixRows.map((f) => f.key)).size} commanders.`,
    '',
    '| Arm | Came back | Lines off after | Moves per deck | Came back vs blend (points) | Lines off vs blend | Moves vs blend | Came back vs v2 row |',
    '|---|---|---|---|---|---|---|---|',
  );
  const fixDiffs = new Map<FixArm, { cameBack: Interval; offAfter: Interval; moves: Interval; overV2: Interval }>();
  for (const arm of fixArmsOf(input)) {
    const of = (f: (g: RepairGrade) => number) => (row: (typeof r.fixRows)[number]) => f(row.grades[arm]!);
    const ref = (f: (g: RepairGrade) => number) => (row: (typeof r.fixRows)[number]) => f(row.grades.blend);
    const d = {
      cameBack: pairedOverCommanders(
        r.fixRows,
        of((g) => g.cameBack),
        ref((g) => g.cameBack),
        e,
      ),
      offAfter: pairedOverCommanders(
        r.fixRows,
        of((g) => g.offAfter),
        ref((g) => g.offAfter),
        e,
      ),
      moves: pairedOverCommanders(
        r.fixRows,
        of((g) => g.moves),
        ref((g) => g.moves),
        e,
      ),
      overV2: pairedOverCommanders(
        r.fixRows,
        of((g) => g.cameBack),
        (row) => row.grades.v2.cameBack,
        e,
      ),
    };
    fixDiffs.set(arm, d);
    lines.push(
      `| ${FIX_ARMS[arm]} | ${(mean(r.fixRows.map(of((g) => g.cameBack))) * 100).toFixed(1)}% | ${mean(r.fixRows.map(of((g) => g.offAfter))).toFixed(2)} | ` +
        `${mean(r.fixRows.map(of((g) => g.moves))).toFixed(2)} | ${arm === 'blend' ? '' : points(d.cameBack)} | ${arm === 'blend' ? '' : signed(d.offAfter)} | ` +
        `${arm === 'blend' ? '' : signed(d.moves)} | ${V4_ARMS.has(arm) ? points(d.overV2) : ''} |`,
    );
  }
  const fixVerdictOf = (arm: FixArm) => {
    const d = fixDiffs.get(arm)!;
    return stepVerdict(d.cameBack, [
      { name: 'lines off after', worse: d.offAfter.mean > FIX_LINES_OFF_TOLERANCE },
      ...(V4_ARMS.has(arm) ? [{ name: `EASE's own part ("came back" against the v2 row)`, worse: d.overV2.mean < 0 }] : []),
    ]);
  };
  const fixCandidates: FixArm[] = input.final && input.fixPick ? [input.fixPick as FixArm] : input.pruned ? ['v4', 'v4Pruned'] : ['v4'];
  lines.push(
    '',
    `The rule (frozen before the final half): the v4 row goes when its "came back" gain over the blend has an interval above 0, lines off ` +
      `after rise on average by at most ${FIX_LINES_OFF_TOLERANCE} a deck (noise below that), and "came back" is at least the v2 row's on average. The v2 row is the control: a v4 gain the v2 row ` +
      `also has is the learned row's, not EASE's.`,
    '',
  );
  for (const arm of fixCandidates) {
    if (!(arm in FIX_ARMS)) throw new Error(`--fix-pick: ${arm} is not a Fix arm (${Object.keys(FIX_ARMS).join(', ')}).`);
    const v = fixVerdictOf(arm);
    lines.push(`- ${FIX_ARMS[arm]} (\`${arm}\`): **${v.go ? 'go' : 'no-go'}**${v.go ? '' : `: ${v.reasons.join('; ')}`}.`);
  }
  const v2Fix = fixVerdictOf('v2');
  lines.push(`- Control, ${FIX_ARMS.v2}: ${v2Fix.go ? 'would go' : `would not go (${v2Fix.reasons.join('; ')})`}.`);
  if (input.pruned) {
    const cameBack = (arm: FixArm) => (row: (typeof r.fixRows)[number]) => row.grades[arm]!.cameBack;
    const offAfter = (arm: FixArm) => (row: (typeof r.fixRows)[number]) => row.grades[arm]!.offAfter;
    lines.push(
      `- Pruned against full, paired over commanders: came back ${points(pairedOverCommanders(r.fixRows, cameBack('v4Pruned'), cameBack('v4'), e))}, ` +
        `lines off after ${signed(pairedOverCommanders(r.fixRows, offAfter('v4Pruned'), offAfter('v4'), e))} (${FIX_ARMS.v4Pruned} minus ${FIX_ARMS.v4}).`,
    );
  }
  const fixGo = fixCandidates.some((a) => fixVerdictOf(a).go);
  lines.push('', `**Fix verdict (${half} half): ${fixGo ? 'go' : 'no-go'}.**`);
  return lines;
}
