import {
  gradeInputsReader,
  gradeStampMatches,
  parseGradeGlobals,
  type GradeGlobals,
  type GradeInputsOf,
  type GradePayload,
} from "@mtg/core/scoring";
import { cachedConfig, dropCachedConfig } from "./config-cache";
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
