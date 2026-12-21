import { z } from 'zod';
import {
  commanderFit,
  commanderTagVector,
  commanderTribes,
  creatureSubtypes,
  creatureTypes,
  EMPTY_TAG_PROFILE,
  gradeInputsFrom,
  keywordNamer,
  namesAnyTribe,
  NO_JOB_STATS,
  similarRate,
  type CommanderFitContext,
  type CreatureTypes,
  type GradeTagStats,
  type JobStats,
  type SimilarKey,
  type TagProfile,
} from './grade';
import type { LearnedGradeInput } from './learned-adds';

/**
 * The card grade's inputs as a Build request receives them (T131): what `serving_grade_inputs` returns for its
 * commanders and cards, and what `serving_grade_globals` returns once per server instance. The reader turns them into
 * each card's grade columns with the functions the fit computed them with (`grade.ts`), so a served card reads what it
 * read in the fit.
 */

const stateSchema = z.object({ stamp: z.string(), minDecks: z.number() });

const globalsSchema = z.object({
  state: stateSchema.nullable(),
  globals: z.object({ creatureTypes: z.array(z.tuple([z.string(), z.number()])), minDecks: z.number() }).nullable(),
  tags: z.array(z.tuple([z.number(), z.number(), z.number()])),
});

/** What every request shares: the tags' grade idf and corpus share by ordinal, and the creature types. */
export interface GradeGlobals {
  /** The precompute pass that wrote them (`precompute_state` part `grade`). */
  stamp: string;
  minDecks: number;
  stats: GradeTagStats;
  types: CreatureTypes;
}

/** `serving_grade_globals`' value; null before the precompute's first pass. Throws on a malformed value. */
export function parseGradeGlobals(raw: unknown): GradeGlobals | null {
  const parsed = globalsSchema.parse(raw);
  if (!parsed.state || !parsed.globals) return null;
  const idf: number[] = [];
  const share: number[] = [];
  for (const [ordinal, i, s] of parsed.tags) {
    idf[ordinal] = i;
    share[ordinal] = s;
  }
  return {
    stamp: parsed.state.stamp,
    minDecks: parsed.state.minDecks,
    stats: { idf: (t) => idf[t] ?? 0, share: (t) => share[t] ?? 0 },
    types: creatureTypes(parsed.globals.creatureTypes),
  };
}

const cardSchema = z.tuple([
  z.number(), // id
  z.number(), // mana value
  z.number(), // colour identity
  z.string(), // type line
  z.array(z.string()), // keywords
  z.number().nullable(), // cheapest usd
  z.array(z.number()), // jobs, as tag ordinals
  z.number(), // separate jobs
  z.array(z.string()), // creature types its text names
  z.array(z.number()), // functional tags (parents included), as ordinals
  z.number().nullable(), // colour baseline: decks with
  z.number().nullable(), // colour baseline: eligible decks
  z.array(z.number()), // decks with it under each similar key, in the set's order
]);

const payloadSchema = z.object({
  state: stateSchema.nullable(),
  identity: z.number(),
  cards: z.array(cardSchema),
  commanders: z.array(z.tuple([z.number(), z.string(), z.string(), z.array(z.number())])),
  jobs: z.array(z.tuple([z.number(), z.number(), z.array(z.tuple([z.number(), z.number()]))])),
  set: z
    .object({
      tagSlots: z.number(),
      similarTagSlots: z.number(),
      similar: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])),
      tags: z.array(z.tuple([z.number(), z.number(), z.number()])),
    })
    .nullable(),
});

export type GradePayload = z.infer<typeof payloadSchema>;

/** `serving_grade_inputs`' value. Throws on a malformed value. */
export const parseGradePayload = (raw: unknown): GradePayload => payloadSchema.parse(raw);

/**
 * Two reads for the same commanders as one (the tournament extras' cards beside the build pool's): every card and job of
 * either, and the set's tag counts for the tags either's cards hold. Each read carries a job's play only at its own
 * cards' mana values, so a job both hold keeps the play of both.
 */
export function mergeGradePayloads(a: GradePayload, b: GradePayload): GradePayload {
  const union = <T>(x: readonly T[], y: readonly T[], key: (v: T) => number) => [
    ...new Map([...x, ...y].map((v) => [key(v), v] as const)).values(),
  ];
  const jobs = new Map(a.jobs.map((j) => [j[0], j] as const));
  for (const job of b.jobs) {
    const held = jobs.get(job[0]);
    jobs.set(job[0], held ? [held[0], held[1], union(held[2], job[2], (p) => p[0]).sort((x, y) => x[0] - y[0])] : job);
  }
  return {
    ...a,
    cards: union(a.cards, b.cards, (c) => c[0]),
    jobs: [...jobs.values()],
    set: a.set && b.set ? { ...a.set, tags: union(a.set.tags, b.set.tags, (t) => t[0]) } : a.set,
  };
}

/** A payload written by another precompute pass than the globals were: read the globals again, or fall back. */
export const gradeStampMatches = (payload: GradePayload, globals: GradeGlobals): boolean =>
  payload.state !== null && payload.state.stamp === globals.stamp && payload.state.minDecks === globals.minDecks;

/**
 * Each card's grade columns under the payload's commanders. A card the payload doesn't hold reads as a card with no data:
 * no job, untagged, no price, the colour baseline 0. Throws when the payload and the globals come from different passes
 * (`gradeStampMatches`).
 */
export function gradeInputsReader(
  payload: GradePayload,
  globals: GradeGlobals,
  shrinkAlpha: number,
): (cardId: number) => LearnedGradeInput {
  if (!gradeStampMatches(payload, globals)) throw new Error('The grade inputs and the cached grade settings come from different passes.');
  const cards = new Map(payload.cards.map((row) => [row[0], row] as const));
  const jobs = new Map<number, JobStats>(
    payload.jobs.map(([ordinal, median, play]) => [ordinal, { median, playByValue: new Map(play) }] as const),
  );
  const statsOf = (ordinal: number) => jobs.get(ordinal) ?? NO_JOB_STATS;
  const baselineOf = (cardId: number) => {
    const row = cards.get(cardId);
    const decksWith = row?.[10] ?? null;
    const eligible = row?.[11] ?? null;
    return decksWith !== null && eligible !== null && eligible >= globals.minDecks ? decksWith / Math.max(eligible, 1) : 0;
  };

  const commanders = payload.commanders.map(([, typeLine, text, ordinals]) => ({ typeLine, text, ordinals }));
  const tribes = commanderTribes(commanders, globals.types);
  const commanderTags = commanderTagVector(
    commanders.map((c) => c.ordinals),
    globals.stats,
  );
  const set = payload.set;
  const own: number[] = [];
  const near: number[] = [];
  for (const [ordinal, ownCount, nearCount] of set?.tags ?? []) {
    own[ordinal] = ownCount;
    near[ordinal] = nearCount;
  }
  const ownTags: TagProfile = set ? { slots: set.tagSlots, counts: own } : EMPTY_TAG_PROFILE;
  const similarTags: TagProfile = set ? { slots: set.similarTagSlots, counts: near } : EMPTY_TAG_PROFILE;
  const similar: SimilarKey[] = (set?.similar ?? []).map(([, weight, decks, identity], i) => ({
    weight,
    decks,
    identity,
    decksWith: (cardId) => cards.get(cardId)?.[12][i] ?? 0,
  }));
  const ctx: CommanderFitContext = {
    stats: globals.stats,
    types: globals.types,
    ownTags,
    similarTags,
    commanderTags: commanderTags.vector,
    commanderNorm: commanderTags.norm,
    tribes,
    namesKeyword: keywordNamer(commanders.map((c) => c.text).join(' ')),
    similarRate: (cardId) => similarRate(cardId, cards.get(cardId)?.[2] ?? 0, baselineOf(cardId), similar, shrinkAlpha),
  };

  const known = new Map<number, LearnedGradeInput>();
  return (cardId) => {
    let inputs = known.get(cardId);
    if (inputs) return inputs;
    const row = cards.get(cardId);
    const graded = gradeInputsFrom(
      { manaValue: row?.[1] ?? 0, jobs: row?.[6] ?? [], separateJobs: row?.[7] ?? 0, rate: baselineOf(cardId), usd: row?.[5] },
      statsOf,
    );
    const fit = commanderFit(
      cardId,
      {
        tags: row?.[9] ?? [],
        subtypes: creatureSubtypes(row?.[3] ?? ''),
        namesTribe: namesAnyTribe(row?.[8] ?? [], tribes),
        keywords: (row?.[4] ?? []).map((k) => k.toLowerCase()),
      },
      ctx,
    );
    known.set(cardId, (inputs = { ...graded, ...fit }));
    return inputs;
  };
}
