import {
  decodeEaseScores,
  easeFitMismatch,
  parseLearnedRanker,
  parseScoringConfig,
  quantileEaseScore,
  type EaseContext,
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
      .in("key", [SCORING_KEY, LEARNED_KEY, DECK_LEARNED_KEY, EASE_KEY]);
    if (error) throw new Error(`Loading scoring settings failed: ${error.message}`);
    const value = (key: string) => data?.find((row) => row.key === key)?.value;
    const scoring = value(SCORING_KEY);
    const learned = parseLearnedRanker(value(LEARNED_KEY));
    return {
      scoring: parseScoringConfig(scoring && typeof scoring === "object" && learned ? { ...scoring, learned } : scoring),
      ease: value(EASE_KEY),
      deckLearned: value(DECK_LEARNED_KEY),
    };
  });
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

/** Keep each step's existing scorer when disabled and fall back to the base learned row if EASE fails. */
export function selectDeckScoring(
  config: Awaited<ReturnType<typeof loadDeckScoringConfig>>,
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
