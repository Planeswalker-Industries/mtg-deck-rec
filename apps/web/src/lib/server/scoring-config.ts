import {
  decodeEaseScores,
  learnedRankerSchema,
  easeFitMismatch,
  parseLearnedRanker,
  parseScoringConfig,
  quantileEaseScore,
  type EaseContext,
  type LearnedRanker,
  type ScoringConfig,
} from "@mtg/core/scoring";
import { z } from "zod";
import { logError } from "./error-log";
import { cachedConfig } from "./config-cache";
import { createAdminClient } from "./supabase-admin";

/** The scoring row, and the learned add score's weights, which live in a row of their own. */
const SCORING_KEY = "scoring";
const LEARNED_KEY = "learned_ranker";
const DECK_LEARNED_KEY = "learned_ranker_deck";
/** The card grade's row (T131), read by Build alone. */
const BUILD_LEARNED_KEY = "learned_ranker_build";
const EASE_KEY = "ease";

/**
 * The `app_config.ease` settings the app serves with. The four fit-only settings are optional here: `easeFitMismatch`
 * names one that is missing, so the ticket says which.
 */
const easeSettingsSchema = z.object({
  links: z.number().int().positive(),
  neutralQuantile: z.number().min(0).max(1),
  ridgeShare: z.number().optional(),
  maxItems: z.number().optional(),
  minSupport: z.number().optional(),
  minDecks: z.number().optional(),
});

function loadScoringRows() {
  return cachedConfig("scoring", async () => {
    const { data, error } = await createAdminClient()
      .from("app_config")
      .select("key, value")
      .in("key", [SCORING_KEY, LEARNED_KEY, DECK_LEARNED_KEY, EASE_KEY, BUILD_LEARNED_KEY]);
    if (error) throw new Error(`Loading scoring settings failed: ${error.message}`);
    const value = (key: string) => data?.find((row) => row.key === key)?.value;
    const scoring = value(SCORING_KEY);
    const learned = parseLearnedRanker(value(LEARNED_KEY));
    const parsed = parseScoringConfig(scoring && typeof scoring === "object" && learned ? { ...scoring, learned } : scoring);
    return {
      scoring: parsed,
      ease: value(EASE_KEY),
      deckLearned: value(DECK_LEARNED_KEY),
      buildLearned: buildLearnedOf(value(BUILD_LEARNED_KEY), parsed),
    };
  });
}

/**
 * The card grade's row (T131) when Build can serve it: a v5 row carrying the corpus settings it was fitted under. A
 * missing or unusable row opens one ticket per load while a mode's switch is on, and that mode keeps its scorer.
 */
function buildLearnedOf(value: unknown, scoring: ScoringConfig): LearnedRanker | null {
  const switchedOn = scoring.build.grade?.collection === true || scoring.build.grade?.allCards === true;
  const parsed = value === undefined || value === null ? null : learnedRankerSchema.safeParse(value);
  const problem = !parsed
    ? "the grade switch is on, and app_config.learned_ranker_build is missing"
    : !parsed.success
      ? `app_config.learned_ranker_build is malformed: ${parsed.error.message}`
      : parsed.data.version !== 5 || !parsed.data.params.grade
        ? "app_config.learned_ranker_build is not a version 5 row with the settings it was fitted under"
        : null;
  if (problem === null && parsed?.success) return parsed.data;
  if (switchedOn) logError({ area: "recs.grade", error: new Error(problem ?? "unusable row") });
  return null;
}

/**
 * Every scoring weight and threshold (`app_config.scoring`, T057), with the learned add score's weights folded in as
 * `learned` when `app_config.learned_ranker` exists (without it, adds and builds use `weights.add`). The rows are
 * private, since the repo is public and the weights are kept out of view too, so they are read with the server's
 * secret key; never pass the result to client code. Cached per server instance for a minute like the other settings.
 * A missing or malformed scoring row, or a malformed learned row, is an error.
 */
export async function loadScoringConfig(): Promise<ScoringConfig> {
  return (await loadScoringRows()).scoring;
}

export const loadDeckScoringConfig = loadScoringRows;

/**
 * Build's scoring: `loadScoringConfig`'s, with the card grade's row folded in as `buildLearned` when it is usable (T131).
 * Only Build reads it; every other caller loads the scoring without it.
 */
export async function loadBuildScoringConfig(): Promise<ScoringConfig> {
  const { scoring, buildLearned } = await loadScoringRows();
  return buildLearned ? { ...scoring, buildLearned } : scoring;
}

/** Whether a build in this mode scores with the card grade's row (T131): its switch is on and the row is usable. */
export const gradedBuild = (scoring: ScoringConfig, mode: "collection" | "allCards"): boolean =>
  scoring.build.grade?.[mode] === true && !!scoring.buildLearned;

/** Keep each step's existing scorer when disabled and fall back to the base learned row if EASE fails. */
export function selectDeckScoring(
  config: Pick<Awaited<ReturnType<typeof loadDeckScoringConfig>>, "scoring" | "ease" | "deckLearned">,
  step: "add" | "swap" | "fix",
  payload: unknown,
  visible: readonly number[],
  omitCardId?: number,
): { scoring: ScoringConfig; easeFor?: (candidates: readonly number[]) => EaseContext } {
  const { scoring, ease, deckLearned } = config;
  if (!ease || typeof ease !== "object" || !("enabled" in ease) || ease.enabled !== true) {
    return { scoring: step === "add" ? scoring : { ...scoring, learned: null } };
  }
  try {
    const settings = easeSettingsSchema.parse(ease);
    const learned = parseLearnedRanker(deckLearned);
    if (learned?.version !== 4) throw new Error("The deck ranker's EASE settings do not match app_config.ease");
    const differs = easeFitMismatch(learned.ease, settings);
    if (differs) {
      throw new Error(
        `The deck ranker's EASE setting ${differs} (${learned.ease[differs]}) does not match app_config.ease (${settings[differs]})`,
      );
    }
    // Swap shares the full-deck pair read, but its EASE features score without the outgoing card.
    if (omitCardId !== undefined && payload && typeof payload === "object" && "rows" in payload && Array.isArray(payload.rows)) {
      payload = { ...payload, rows: payload.rows.filter((row) => !Array.isArray(row) || row[0] !== omitCardId) };
      visible = visible.filter((id) => id !== omitCardId);
    }
    const model = decodeEaseScores(payload, visible, settings.links);
    return {
      scoring: { ...scoring, learned },
      easeFor: (candidates) => {
        if (!model) return { input: () => ({ own: 0, colour: 0 }) };
        const neutral = quantileEaseScore(model.scores, candidates, settings.neutralQuantile);
        return {
          input: (cardId) => {
            const score = model.scores.get(cardId) ?? neutral;
            return model.colour ? { own: 0, colour: score } : { own: score, colour: 0 };
          },
        };
      },
    };
  } catch (error) {
    logError({ area: "recs.ease", error, context: { step } });
    return { scoring };
  }
}
