import { ADD_POOL_SIZE, buildScorerOf, type BuildMode, type LearnedRanker } from "@mtg/core/scoring";
import type { AdminBuildExplainer, AdminLearnedRanker } from "@/lib/admin/types";
import { loadCorpusConfig } from "./corpus";
import { gradeRowServes } from "./grade-inputs";
import { loadRoleTargets } from "./recs";
import { gradedBuild, loadBuildScoringConfig } from "./scoring-config";
import { createPublicClient } from "./supabase";
import { createAdminClient } from "./supabase-admin";

const SERVING_LIMITS_KEY = "serving_limits";

const rankerOf = (row: LearnedRanker): AdminLearnedRanker => ({
  version: row.version,
  features: [...row.features],
  weights: [...row.weights],
  newCardMonths: row.version === 1 ? null : row.params.newCardMonths,
  groupPriorDecks: row.version !== 1 && row.params.bandMatched ? row.params.commanderBandPriorDecks : null,
});

/**
 * Everything the "How Build works" screen reads, live: the scoring row and the rankers Build scores with (private, read
 * with the server's secret key), the corpus thresholds, the role targets, the pool cap, and how many commanders draw on
 * a pool of their own. The same loaders and switch the build itself uses, so the screen explains the settings production
 * runs on.
 */
export async function getAdminBuildExplainer(): Promise<AdminBuildExplainer> {
  const admin = createAdminClient();
  const publicDb = createPublicClient();
  const [scoring, corpus, roles, limits, own, all] = await Promise.all([
    loadBuildScoringConfig(),
    loadCorpusConfig(publicDb),
    loadRoleTargets(publicDb),
    admin.from("app_config").select("value").eq("key", SERVING_LIMITS_KEY).maybeSingle(),
    admin.from("commander_sets").select("commander_1", { count: "exact", head: true }).eq("use_commander", true),
    admin.from("commander_sets").select("commander_1", { count: "exact", head: true }),
  ]);
  for (const r of [limits, own, all]) if (r.error) throw new Error(`Loading the build explainer failed: ${r.error.message}`);
  const poolCards = (limits.data?.value as { poolCards?: unknown } | null)?.poolCards;
  const { learned, buildLearned } = scoring;
  const { settings } = corpus;
  const wantsGrade = gradedBuild(scoring, "collection") || gradedBuild(scoring, "allCards");
  const gradeServes = wantsGrade && !!buildLearned && (await gradeRowServes(buildLearned, settings.shrinkAlpha));
  const modeOf = (mode: BuildMode) => ({
    scorer: buildScorerOf(scoring, mode, gradeServes),
    fallback: buildScorerOf(scoring, mode, false),
    gradeSwitchedOn: scoring.build.grade?.[mode] === true,
  });
  return {
    modes: { collection: modeOf("collection"), allCards: modeOf("allCards") },
    rankers: { grade: buildLearned ? rankerOf(buildLearned) : null, learned: learned ? rankerOf(learned) : null },
    addWeights: { ...scoring.weights.add },
    // The blend shrinks a group's rate by the corpus's own α (`blendPlayRates`).
    blendGroupPriorDecks: scoring.corpus.bandMatched ? settings.shrinkAlpha : null,
    build: {
      landCounts: [...scoring.build.landCounts],
      basicLandCounts: [...scoring.build.basicLandCounts],
      qualityFloor: scoring.build.qualityFloor,
      colourSourceCaps: [...scoring.build.colourSourceCaps],
      // Unset means the Combos step is off, as `buildDeck` reads it.
      extraCombos: scoring.build.extraCombos ?? 0,
      reachBracket: scoring.build.reachBracket === true,
    },
    priceFloorUsd: scoring.collection.priceFloorUsd,
    corpus: {
      minDecks: settings.minDecks,
      fullDecks: settings.fullDecks,
      shrinkAlpha: settings.shrinkAlpha,
      edhrecPriorCap: settings.edhrecPriorCap,
    },
    roleTargets: roles.map((r) => ({ label: r.label, target: r.target })),
    poolCards: typeof poolCards === "number" ? Math.min(poolCards, ADD_POOL_SIZE) : ADD_POOL_SIZE,
    commanderLists: { own: own.count ?? 0, all: all.count ?? 0 },
  };
}
