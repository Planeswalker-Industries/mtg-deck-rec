import {
  gradeInputsReader,
  gradeStampMatches,
  parseGradeGlobals,
  type GradeGlobals,
  type GradeInputsOf,
  type GradePayload,
  type LearnedRanker,
} from "@mtg/core/scoring";
import { cachedConfig, dropCachedConfig } from "./config-cache";
import { logError } from "./error-log";
import { createAdminClient } from "./supabase-admin";

/** The card grade's settings every Build request shares (T131): tags' grade stats, creature types, the pass's stamp. */
const GRADE_GLOBALS_KEY = "grade-globals";

/** `serving_grade_globals`, cached per server instance for a minute like the other settings; null before the first pass. */
export function loadGradeGlobals(): Promise<GradeGlobals | null> {
  return cachedConfig(GRADE_GLOBALS_KEY, async () => {
    const { data, error } = await createAdminClient().rpc("serving_grade_globals");
    if (error) throw new Error(`Loading the grade settings failed: ${error.message}`);
    return parseGradeGlobals(data);
  });
}

/**
 * Each card's grade columns for a build's payload. A payload from a newer precompute pass than the cached settings reads
 * them again once; null when the two still differ or no pass has run, so the build keeps its mode's scorer.
 */
export async function gradeInputsFor(payload: GradePayload, shrinkAlpha: number): Promise<GradeInputsOf | null> {
  let globals = await loadGradeGlobals();
  if (globals && !gradeStampMatches(payload, globals)) {
    dropCachedConfig(GRADE_GLOBALS_KEY);
    globals = await loadGradeGlobals();
  }
  return globals && gradeStampMatches(payload, globals) ? gradeInputsReader(payload, globals, shrinkAlpha) : null;
}

/** Why builds can't score with the grade's row: it was fitted under other settings than the live ones. Null when they can. */
function fitProblem(row: LearnedRanker, shrinkAlpha: number, passMinDecks: number | undefined): string | null {
  const fit = row.version === 5 ? row.params.grade : undefined;
  if (!fit) return "the grade row carries no fit settings";
  if (fit.shrinkAlpha !== shrinkAlpha) {
    return `the grade row was fitted with shrinkAlpha ${fit.shrinkAlpha}; app_config.corpus has ${shrinkAlpha}`;
  }
  if (passMinDecks !== fit.minDecks) {
    return `the grade row was fitted with minDecks ${fit.minDecks}; the grade pass ran with ${passMinDecks ?? "none"}`;
  }
  return null;
}

/**
 * Whether builds can score with the grade's row now, for the admin's "How Build works": what `gradeInputsForBuild` asks
 * of every build, less the commander's own payload. False opens the same ticket.
 */
export async function gradeRowServes(row: LearnedRanker, shrinkAlpha: number): Promise<boolean> {
  try {
    const problem = fitProblem(row, shrinkAlpha, (await loadGradeGlobals())?.minDecks);
    if (problem) throw new Error(problem);
    return true;
  } catch (error) {
    logError({ area: "recs.grade", error });
    return false;
  }
}

/**
 * The grade's inputs for a build scored by the card grade's row (T131), or null with one ticket, and the mode keeps its
 * scorer: when the round carried none, the row's fit settings differ from the live ones, no grade pass has run, or
 * reading them throws.
 */
export async function gradeInputsForBuild(
  payload: GradePayload | Error | null,
  row: LearnedRanker,
  shrinkAlpha: number,
): Promise<GradeInputsOf | null> {
  try {
    if (payload instanceof Error) throw payload;
    if (!payload) throw new Error("the build's round carried no grade inputs");
    const problem = fitProblem(row, shrinkAlpha, payload.state?.minDecks);
    if (problem) throw new Error(problem);
    const inputs = await gradeInputsFor(payload, shrinkAlpha);
    if (!inputs) throw new Error("the grade pass is missing, or newer than the cached grade settings");
    return inputs;
  } catch (error) {
    logError({ area: "recs.grade", error });
    return null;
  }
}
