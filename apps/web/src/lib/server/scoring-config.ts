import { parseLearnedRanker, parseScoringConfig, type ScoringConfig } from "@mtg/core/scoring";
import { cachedConfig } from "./config-cache";
import { createAdminClient } from "./supabase-admin";

/** The scoring row, and the learned add score's weights, which live in a row of their own. */
const SCORING_KEY = "scoring";
const LEARNED_KEY = "learned_ranker";

/**
 * Every scoring weight and threshold (`app_config.scoring`, T057), with the learned add score's weights folded in as
 * `learned` when `app_config.learned_ranker` exists (without it, adds and builds use `weights.add`). The rows are
 * private, since the repo is public and the weights are kept out of view too, so they are read with the server's
 * secret key; never pass the result to client code. Cached per server instance for a minute like the other settings.
 * A missing or malformed scoring row, or a malformed learned row, is an error.
 */
export function loadScoringConfig(): Promise<ScoringConfig> {
  return cachedConfig("scoring", async () => {
    const { data, error } = await createAdminClient().from("app_config").select("key, value").in("key", [SCORING_KEY, LEARNED_KEY]);
    if (error) throw new Error(`Loading scoring settings failed: ${error.message}`);
    const value = (key: string) => data?.find((row) => row.key === key)?.value;
    const scoring = value(SCORING_KEY);
    const learned = parseLearnedRanker(value(LEARNED_KEY));
    return parseScoringConfig(scoring && typeof scoring === "object" && learned ? { ...scoring, learned } : scoring);
  });
}
