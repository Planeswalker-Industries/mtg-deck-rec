import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { maskToIdentity } from '@mtg/core/commander';
import { colourRate, foldIn, sample, seededRandom, type CommanderMixes, type PlanModel, type PlanSplit } from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { connect } from '../lib/db';
import type { EvalDeck } from './eval-holdout';
import { armName, loadPlanCache, playDistribution, type PlanArm } from './eval-plans';
import { signatureCards, tagRatios } from './eval-plans-gallery';

/**
 * The plans' intrinsic checks (T122, Task 3): do the fitted plans behave like strategies? Read on the development half's
 * graded decks, per **colour slice** (plan × colour identity): a deck never pays for a plan's cards outside its colours,
 * so one plan slot holds a strategy per colour identity, and each slice is judged on its own colours' cards.
 *
 * A deck's θ is its whole-deck fold-in blended with its commander's plan mix at the owner's prior weight, and the deck
 * belongs to the slice of its top plan in its colours. Three checks, bars fixed by the plan:
 * - Concentration: the median graded deck puts at least 60% of θ on its top 3 plans.
 * - Tag signature: at least 70% of the graded decks' slices have 3 or more functional tags at 3 times the colours'
 *   baseline rate among the slice's top 50 signature cards (the same tags that label the gallery).
 * - Shared across commanders: at least 70% of slices top decks of 5 or more commanders, read on the **base** decks (owner,
 *   2026-12-06): 10,000 graded decks spread over hundreds of slices leave most slices too few decks to show 5 commanders,
 *   so the graded decks failed slices for their sample size. The graded decks' count stays in the report as context.
 */

/** The commander's mix in a graded deck's θ: the owner's choice of 2026-12-06, the grid's best prior weight at K = 100. */
export const INTRINSIC_PRIOR_WEIGHT = 0.5;
/** Concentration: plans counted per deck, and the share of θ the median deck puts on them. */
const CONCENTRATION_TOP_PLANS = 3;
const CONCENTRATION_MIN_SHARE = 0.6;
/** Tag signature: a tag counts at this ratio over the colours' baseline, a slice passes with this many such tags. */
const SIGNATURE_MIN_RATIO = 3;
const SIGNATURE_MIN_TAGS = 3;
/** Shared: a slice passes when its decks come from at least this many commanders. */
const SHARED_MIN_COMMANDERS = 5;
/** Both slice checks pass when at least this share of the judged slices does. */
const SLICE_PASS_SHARE = 0.7;
/** A slice is judged when it tops at least this many decks (graded for the tag check, base for the shared check): fewer
 * can't show 5 commanders, so the shared check would fail it for its sample size, not its content. */
export const SLICE_MIN_DECKS = SHARED_MIN_COMMANDERS;
/** Other cut-offs the report reruns both slice checks at, so the choice of judged slices can be seen not to decide them. */
const SENSITIVITY_MIN_DECKS = [1, 20];
/** Slices listed in the report's table. */
const REPORT_SLICES = 60;
/** Tags shown per slice in the table. */
const REPORT_TAGS = 3;
/** Graded decks the report shows by their top plans, and plans per deck: enough to see whether a deck's spread is one
 * theme plus generic packages or noise. */
const SAMPLE_DECKS = 10;
const SAMPLE_TOP_PLANS = 5;
const PERCENT = 100;
const MS_PER_SECOND = 1000;

export interface SliceStats {
  plan: number;
  identity: number;
  /** Graded decks whose top plan this is, and their distinct commanders. */
  decks: number;
  commanders: number;
  /** Signature cards in these colours (lift ≥ 2). */
  signature: number;
  /** Tags at the bar's ratio among the slice's top signature cards, highest first. */
  tags: { tag: number; ratio: number; cards: number }[];
}

export interface IntrinsicResult {
  decks: number;
  /** Graded decks with neither a fold-in nor a commander or colours' mix: no θ, left out. */
  emptyDecks: number;
  /** Per deck, the share of θ on its top 3 plans: blended, and the fold-in alone for comparison. */
  topShares: number[];
  foldInTopShares: number[];
  /** Colour count per deck, aligned with `topShares`. */
  colourCounts: number[];
  slices: SliceStats[];
}

const colourCount = (identity: number) => maskToIdentity(identity).length;

/** Each functional tag's share of the plays of decks of one colour identity: Σ_c B_gc · [tag on c] / Σ_c B_gc. Without
 * a background the overall play shares of the colours' cards stand in. */
export function colourTagBaseline(
  model: PlanModel,
  identity: number,
  cardTags: ReadonlyMap<number, readonly number[]>,
  overall: ReadonlyMap<number, number>,
  cardIdentity: ReadonlyMap<number, number>,
): Map<number, number> {
  const sums = new Map<number, number>();
  let total = 0;
  for (const card of model.vocab) {
    const rate = model.rates
      ? colourRate(model, identity, card)
      : ((cardIdentity.get(card) ?? 0) & ~identity) === 0
        ? (overall.get(card) ?? 0)
        : 0;
    if (rate === 0) continue;
    total += rate;
    for (const tag of cardTags.get(card) ?? []) sums.set(tag, (sums.get(tag) ?? 0) + rate);
  }
  return new Map([...sums].map(([tag, s]) => [tag, total > 0 ? s / total : 0]));
}

/** The share of a mixture on its `n` largest plans. */
export function topShare(mixture: Float32Array, n: number = CONCENTRATION_TOP_PLANS): number {
  return [...mixture]
    .sort((a, b) => b - a)
    .slice(0, n)
    .reduce((s, v) => s + v, 0);
}

const median = (values: readonly number[]) => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** θ of a graded deck: (1 − w) · its fold-in + w · its commander's mix (its colours' for a commander the base never saw),
 * normalised; with no fold-in, the mix alone. Null when the deck has neither. */
export function deckTheta(
  model: PlanModel,
  commanders: CommanderMixes,
  deck: { key: string; identity: number; cards: readonly number[] },
  priorWeight: number = INTRINSIC_PRIOR_WEIGHT,
): { theta: Float32Array; folded: Float32Array } | null {
  const folded = foldIn(model, deck.cards, deck.identity);
  const prior = commanders.byCommander.get(deck.key)?.mix ?? commanders.byIdentity.get(deck.identity) ?? null;
  const theta = new Float32Array(model.k);
  let total = 0;
  for (let p = 0; p < model.k; p++) {
    theta[p] = (1 - priorWeight) * folded[p]! + priorWeight * (prior?.[p] ?? 0);
    total += theta[p]!;
  }
  if (total === 0) return null;
  for (let p = 0; p < model.k; p++) theta[p] = theta[p]! / total;
  return { theta, folded };
}

/** Folds in every graded deck, assigns it to its top slice and measures each slice that tops at least one deck. */
export function intrinsicChecks({
  model,
  commanders,
  decks,
  cardTags,
  cardIdentity,
  overall,
  priorWeight = INTRINSIC_PRIOR_WEIGHT,
}: {
  model: PlanModel;
  commanders: CommanderMixes;
  decks: readonly { key: string; identity: number; cards: readonly number[] }[];
  cardTags: ReadonlyMap<number, readonly number[]>;
  cardIdentity: ReadonlyMap<number, number>;
  overall: ReadonlyMap<number, number>;
  priorWeight?: number;
}): IntrinsicResult {
  const topShares: number[] = [];
  const foldInTopShares: number[] = [];
  const colourCounts: number[] = [];
  const bySlice = new Map<string, { plan: number; identity: number; decks: number; commanders: Set<string> }>();
  let emptyDecks = 0;
  for (const deck of decks) {
    const mixed = deckTheta(model, commanders, deck, priorWeight);
    if (!mixed) {
      emptyDecks++;
      continue;
    }
    topShares.push(topShare(mixed.theta));
    if (mixed.folded.some((v) => v > 0)) foldInTopShares.push(topShare(mixed.folded));
    colourCounts.push(colourCount(deck.identity));
    let plan = 0;
    for (let p = 1; p < model.k; p++) if (mixed.theta[p]! > mixed.theta[plan]!) plan = p;
    const key = `${plan}:${deck.identity}`;
    const slice = bySlice.get(key) ?? { plan, identity: deck.identity, decks: 0, commanders: new Set<string>() };
    slice.decks++;
    slice.commanders.add(deck.key);
    bySlice.set(key, slice);
  }

  const baselines = new Map<number, Map<number, number>>();
  const slices = [...bySlice.values()].map((s): SliceStats => {
    const baseline = baselines.get(s.identity) ?? colourTagBaseline(model, s.identity, cardTags, overall, cardIdentity);
    baselines.set(s.identity, baseline);
    const signature = signatureCards(model, s.plan, s.identity, cardIdentity).map((c) => c.card);
    return {
      plan: s.plan,
      identity: s.identity,
      decks: s.decks,
      commanders: s.commanders.size,
      signature: signature.length,
      tags: tagRatios(signature, cardTags, baseline).filter((t) => t.ratio >= SIGNATURE_MIN_RATIO),
    };
  });
  slices.sort((a, b) => b.decks - a.decks || a.plan - b.plan || a.identity - b.identity);
  return { decks: decks.length, emptyDecks, topShares, foldInTopShares, colourCounts, slices };
}

export interface IntrinsicVerdict {
  concentration: { median: number; pass: boolean };
  /** Over slices topping at least `minDecks` graded decks. */
  judged: number;
  judgedDecks: number;
  signature: { passing: number; share: number; pass: boolean };
  /** Over the shared result's slices topping at least `minDecks` of its decks. */
  shared: { judged: number; passing: number; share: number; pass: boolean };
  pass: boolean;
}

/** The three bars: concentration and the tag check on `result` (the graded decks), the shared check on `sharedFrom` (the
 * base decks for the gate), each slice check over slices that top at least `minDecks` decks. */
export function intrinsicVerdict(
  result: IntrinsicResult,
  minDecks: number = SLICE_MIN_DECKS,
  sharedFrom: IntrinsicResult = result,
): IntrinsicVerdict {
  const judged = result.slices.filter((s) => s.decks >= minDecks);
  const sharedJudged = sharedFrom.slices.filter((s) => s.decks >= minDecks);
  const share = (n: number, of: number) => (of > 0 ? n / of : 0);
  const concentration = median(result.topShares);
  const signaturePassing = judged.filter((s) => s.tags.length >= SIGNATURE_MIN_TAGS).length;
  const sharedPassing = sharedJudged.filter((s) => s.commanders >= SHARED_MIN_COMMANDERS).length;
  const signatureShare = share(signaturePassing, judged.length);
  const sharedShare = share(sharedPassing, sharedJudged.length);
  const verdict = {
    concentration: { median: concentration, pass: concentration >= CONCENTRATION_MIN_SHARE },
    judged: judged.length,
    judgedDecks: judged.reduce((n, s) => n + s.decks, 0),
    signature: { passing: signaturePassing, share: signatureShare, pass: signatureShare >= SLICE_PASS_SHARE },
    shared: { judged: sharedJudged.length, passing: sharedPassing, share: sharedShare, pass: sharedShare >= SLICE_PASS_SHARE },
  };
  return { ...verdict, pass: verdict.concentration.pass && verdict.signature.pass && verdict.shared.pass };
}

const colours = (identity: number) => maskToIdentity(identity) || 'C';
const pct = (v: number) => `${(v * PERCENT).toFixed(0)}%`;
const mark = (pass: boolean) => (pass ? 'PASS' : 'FAIL');

export interface SampleDeck {
  commander: string;
  identity: number;
  top: { plan: number; share: number }[];
}

/** `count` graded decks by seed with their top plans by θ: what a deck's spread over plans looks like. */
export function sampleDecks(
  model: PlanModel,
  commanders: CommanderMixes,
  decks: readonly { key: string; identity: number; cards: readonly number[] }[],
  commanderName: (key: string) => string,
  seed: number,
  count: number = SAMPLE_DECKS,
): SampleDeck[] {
  return sample(decks, count, seededRandom(seed)).flatMap((deck) => {
    const mixed = deckTheta(model, commanders, deck);
    if (!mixed) return [];
    const top = [...mixed.theta]
      .map((share, plan) => ({ plan, share }))
      .sort((a, b) => b.share - a.share || a.plan - b.plan)
      .slice(0, SAMPLE_TOP_PLANS);
    return [{ commander: commanderName(deck.key), identity: deck.identity, top }];
  });
}

/** The intrinsic report. `base` is the same checks on the base decks, whose shared count is the gate's. `foldInOnly` is
 * the graded decks with θ from the fold-in alone: half of the gate's θ is the commander's mix, which pulls a commander's
 * decks into one slice, so the report shows how much that decides the bars. */
export function intrinsicReport(
  result: IntrinsicResult,
  base: IntrinsicResult,
  foldInOnly: IntrinsicResult,
  samples: readonly SampleDeck[],
  tagLabels: readonly string[],
  name: string,
  describe: string,
): string {
  const v = intrinsicVerdict(result, SLICE_MIN_DECKS, base);
  const g = intrinsicVerdict(result);
  const f = intrinsicVerdict(foldInOnly);
  const judged = result.slices.filter((s) => s.decks >= SLICE_MIN_DECKS);
  const baseSlice = new Map(base.slices.map((s) => [`${s.plan}:${s.identity}`, s]));
  const baseJudged = base.slices.filter((s) => s.decks >= SLICE_MIN_DECKS);
  const byColours = new Map<number, number[]>();
  result.topShares.forEach((s, i) => byColours.set(result.colourCounts[i]!, [...(byColours.get(result.colourCounts[i]!) ?? []), s]));
  const graded = new Map(result.slices.map((s) => [`${s.plan}:${s.identity}`, s]));
  const label = (s: SliceStats) =>
    s.tags
      .slice(0, REPORT_TAGS)
      .map((t) => `${tagLabels[t.tag] ?? `tag ${t.tag}`} ×${t.ratio.toFixed(1)}`)
      .join(' · ') || '—';
  const lines = [
    `# Plans: intrinsic checks, ${name} (T122, Task 3)`,
    '',
    `**${mark(v.pass)}**: concentration ${mark(v.concentration.pass)}, tag signature ${mark(v.signature.pass)}, shared across commanders ${mark(v.shared.pass)}.`,
    '',
    describe,
    '',
    `Each graded deck's θ = ${1 - INTRINSIC_PRIOR_WEIGHT} × its whole-deck fold-in + ${INTRINSIC_PRIOR_WEIGHT} × its commander's plan mix; ` +
      `the deck belongs to the **colour slice** of its top plan in its colours. ${result.decks} graded decks, ${result.emptyDecks} with no θ. ` +
      `Slices are judged when they top at least ${SLICE_MIN_DECKS} decks (fewer can't show ${SHARED_MIN_COMMANDERS} commanders): ` +
      `${v.judged} of ${result.slices.length} graded decks' slices, holding ${v.judgedDecks} of them. The shared check reads the ` +
      `${base.decks} base decks the same way (${base.emptyDecks} with no θ): ${v.shared.judged} of ${base.slices.length} slices judged, ` +
      `holding ${baseJudged.reduce((n, s) => n + s.decks, 0)} of them.`,
    '',
    '## The three bars',
    '',
    '| check | bar | result | |',
    '|---|---|---|---|',
    `| Concentration | median deck ≥ ${pct(CONCENTRATION_MIN_SHARE)} of θ on its top ${CONCENTRATION_TOP_PLANS} plans | ${pct(v.concentration.median)} (fold-in alone ${pct(median(result.foldInTopShares))}) | ${mark(v.concentration.pass)} |`,
    `| Tag signature | ≥ ${pct(SLICE_PASS_SHARE)} of slices have ${SIGNATURE_MIN_TAGS}+ tags at ${SIGNATURE_MIN_RATIO}× the colours' rate among their top 50 signature cards | ${v.signature.passing} of ${v.judged} (${pct(v.signature.share)}) | ${mark(v.signature.pass)} |`,
    `| Shared across commanders | ≥ ${pct(SLICE_PASS_SHARE)} of slices top base decks of ${SHARED_MIN_COMMANDERS}+ commanders | ${v.shared.passing} of ${v.shared.judged} (${pct(v.shared.share)}) | ${mark(v.shared.pass)} |`,
    '',
    `On the graded decks (context, not the gate): shared ${g.shared.passing} of ${g.shared.judged} (${pct(g.shared.share)}) ${mark(g.shared.pass)}.`,
    '',
    `With θ from the fold-in alone (no commander's mix; context, not the gate): concentration ${pct(f.concentration.median)} ${mark(f.concentration.pass)}, ` +
      `tag signature ${f.signature.passing} of ${f.judged} (${pct(f.signature.share)}) ${mark(f.signature.pass)}, ` +
      `shared ${f.shared.passing} of ${f.judged} (${pct(f.shared.share)}) ${mark(f.shared.pass)}.`,
    '',
    '## How much the judged slices decide it',
    '',
    '| slices topping at least | graded slices | graded decks in them | tag signature | shared (graded) | base slices | shared (base) |',
    '|---|---|---|---|---|---|---|',
    ...[SLICE_MIN_DECKS, ...SENSITIVITY_MIN_DECKS].map((n) => {
      const s = intrinsicVerdict(result, n, base);
      const sg = intrinsicVerdict(result, n);
      return (
        `| ${n} deck${n === 1 ? '' : 's'}${n === SLICE_MIN_DECKS ? ' (the gate)' : ''} | ${s.judged} | ${s.judgedDecks} | ${pct(s.signature.share)} ${mark(s.signature.pass)} | ` +
        `${pct(sg.shared.share)} ${mark(sg.shared.pass)} | ${s.shared.judged} | ${pct(s.shared.share)} ${mark(s.shared.pass)} |`
      );
    }),
    '',
    `## ${samples.length} graded decks by their top ${SAMPLE_TOP_PLANS} plans`,
    '',
    "Sampled by seed. Each plan with its share of the deck's θ and its label in the deck's colours (the slice's top tags; " +
      '— when the slice tops no graded deck).',
    '',
    ...samples.flatMap((d) => [
      `- **${d.commander}** (${colours(d.identity)}): ` +
        d.top
          .map((t) => {
            const slice = graded.get(`${t.plan}:${d.identity}`) ?? baseSlice.get(`${t.plan}:${d.identity}`);
            return `plan ${t.plan} ${pct(t.share)} (${slice ? label(slice) : '—'})`;
          })
          .join('; '),
    ]),
    '',
    '## Concentration by colour count',
    '',
    '| colours | decks | median share on top 3 plans |',
    '|---|---|---|',
    ...[...byColours].sort((a, b) => a[0] - b[0]).map(([n, shares]) => `| ${n} | ${shares.length} | ${pct(median(shares))} |`),
    '',
    `## The ${Math.min(REPORT_SLICES, judged.length)} largest judged slices`,
    '',
    `Tags: the top ${REPORT_TAGS} at ${SIGNATURE_MIN_RATIO}× or more over the colours' rate (×N), the slice's label.`,
    '',
    '| plan | colours | graded decks | commanders | base decks | base commanders | signature cards | tags at the bar | label |',
    '|---|---|---|---|---|---|---|---|---|',
    ...judged
      .slice(0, REPORT_SLICES)
      .map(
        (s) =>
          `| ${s.plan} | ${colours(s.identity)} | ${s.decks} | ${s.commanders} | ${baseSlice.get(`${s.plan}:${s.identity}`)?.decks ?? 0} | ` +
          `${baseSlice.get(`${s.plan}:${s.identity}`)?.commanders ?? 0} | ${s.signature} | ${s.tags.length} | ${label(s)} |`,
      ),
  ];
  return lines.join('\n') + '\n';
}

/** Loads a cached fit, runs the checks on the graded and base decks and writes the report. Returns its path. */
export async function runPlanCheck({
  arm,
  split,
  base,
  graded,
  nonland,
  cardIdentity,
  cardTags,
  tagIds,
  names,
  describe,
}: {
  arm: PlanArm;
  split: PlanSplit;
  base: readonly EvalDeck[];
  graded: readonly EvalDeck[];
  nonland: ReadonlySet<number>;
  cardIdentity: ReadonlyMap<number, number>;
  cardTags: ReadonlyMap<number, readonly number[]>;
  /** Functional tag uuids by index, as the snapshot holds them. */
  tagIds: readonly string[];
  names: ReadonlyMap<number, string>;
  describe: string;
}): Promise<string> {
  const cache = loadPlanCache(split, arm, base.length);
  const toPlanDeck = (d: EvalDeck) => ({ key: d.key, identity: d.identity, cards: d.cardIds.filter((c) => nonland.has(c)) });
  const input = {
    model: cache.model,
    commanders: cache.commanders,
    decks: graded.map(toPlanDeck),
    cardTags,
    cardIdentity,
    overall: playDistribution(base.map(toPlanDeck)),
  };
  const result = intrinsicChecks(input);
  const foldInOnly = intrinsicChecks({ ...input, priorWeight: 0 });
  const baseStarted = Date.now();
  const baseResult = intrinsicChecks({ ...input, decks: base.map(toPlanDeck) });
  console.log(
    `eval:ranker --plans-check: ${armName(arm)}: ${base.length} base decks folded in in ${((Date.now() - baseStarted) / MS_PER_SECOND).toFixed(0)} s`,
  );
  const commanderNames = new Map<string, string>();
  for (const d of graded)
    if (!commanderNames.has(d.key)) commanderNames.set(d.key, d.commanderIds.map((id) => names.get(id) ?? `card ${id}`).join(' + '));
  const samples = sampleDecks(cache.model, cache.commanders, input.decks, (key) => commanderNames.get(key) ?? key, split.seed);
  const sql = connect();
  let labels: string[];
  try {
    const rows = await sql<{ id: string; label: string }[]>`
      select id::text, label from public.tags where id = any(${tagIds as string[]}::uuid[])`;
    const byId = new Map(rows.map((r) => [r.id, r.label]));
    labels = tagIds.map((id) => byId.get(id) ?? id);
  } finally {
    await sql.end();
  }
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `plans-intrinsic-${armName(arm)}.md`);
  writeFileSync(file, intrinsicReport(result, baseResult, foldInOnly, samples, labels, armName(arm), describe));
  return file;
}
