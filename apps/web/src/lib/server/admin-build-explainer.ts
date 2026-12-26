import { ADD_POOL_SIZE } from "@mtg/core/scoring";
import type { AdminBuildExplainer } from "@/lib/admin/types";
import { loadCorpusConfig } from "./corpus";
import { loadRoleTargets } from "./recs";
import { loadScoringConfig } from "./scoring-config";
import { createPublicClient } from "./supabase";
import { createAdminClient } from "./supabase-admin";

const SERVING_LIMITS_KEY = "serving_limits";

/**
 * Everything the "How Build works" screen reads, live: the scoring row and the learned ranker (private, read with the
 * server's secret key), the corpus thresholds, the role targets, the pool cap, and how many commanders draw on a pool
 * of their own. The same loaders the build itself uses, so the screen explains the settings production runs on.
 */
export async function getAdminBuildExplainer(): Promise<AdminBuildExplainer> {
  const admin = createAdminClient();
  const publicDb = createPublicClient();
  const [scoring, corpus, roles, limits, own, all] = await Promise.all([
    loadScoringConfig(),
    loadCorpusConfig(publicDb),
    loadRoleTargets(publicDb),
    admin.from("app_config").select("value").eq("key", SERVING_LIMITS_KEY).maybeSingle(),
    admin.from("commander_sets").select("commander_1", { count: "exact", head: true }).eq("use_commander", true),
    admin.from("commander_sets").select("commander_1", { count: "exact", head: true }),
  ]);
  for (const r of [limits, own, all]) if (r.error) throw new Error(`Loading the build explainer failed: ${r.error.message}`);
  const poolCards = (limits.data?.value as { poolCards?: unknown } | null)?.poolCards;
  const learned = scoring.learned ?? null;
  const { settings } = corpus;
  return {
    learned: learned
      ? {
          version: learned.version,
          features: [...learned.features],
          weights: [...learned.weights],
          newCardMonths: learned.version === 2 ? learned.params.newCardMonths : null,
        }
      : null,
    addWeights: { ...scoring.weights.add },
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
