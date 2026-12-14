import {
  bracketCardsFrom,
  type BracketCardsRow,
  type PowerCatalog,
  parseBracketRules,
  type BracketCards,
  type BracketRules,
} from "@mtg/core/commander";
import type { DeckBracketFacts } from "@mtg/core/scoring";
import { cachedConfig } from "./config-cache";
import { logError } from "./error-log";
import type { PublicClient } from "./supabase";

/** `app_config.brackets` (public): the bracket rules' tags and limits (T060), cached per instance for a minute. */
export function loadBracketRules(db: PublicClient): Promise<BracketRules> {
  return cachedConfig("brackets", async () => {
    const { data, error } = await db.rpc("get_public_config", { p_key: "brackets" });
    if (error) throw new Error(`Loading bracket rules failed: ${error.message}`);
    return parseBracketRules(data);
  });
}

/** The cards the bracket rules watch (mass land denial, extra turns), cached like the rules. */
export function loadBracketCards(db: PublicClient): Promise<BracketCards> {
  return cachedConfig("bracket_cards", async () => {
    const { data, error } = await db.rpc("bracket_cards");
    if (error) throw new Error(`Loading bracket cards failed: ${error.message}`);
    const value = (data ?? {}) as BracketCardsRow;
    return bracketCardsFrom(value);
  });
}

/** The bracket rules and the cards they watch, read together (both cached). */
export async function loadBracketBasics(db: PublicClient): Promise<Omit<DeckBracketFacts, "combos">> {
  const [rules, cards, catalog] = await Promise.all([loadBracketRules(db), loadBracketCards(db), loadPowerCatalog(db)]);
  return { rules, cards, ...(catalog.size && rules.powerCuts ? { catalog } : {}) };
}

/**
 * One cached read for the catalog. Also covers cards absent from a commander pool. The power reading is an addition to
 * the bracket rules, never a dependency: when the read fails (a schema without `bracket_power_rates`, a slow database)
 * requests go on with the rules alone, and the failure opens a warning ticket. A failed read isn't cached.
 */
export async function loadPowerCatalog(db: PublicClient): Promise<PowerCatalog> {
  try {
    return await cachedConfig("bracket_power_rates", async () => {
      const { data, error } = await db.rpc("bracket_power_rates");
      if (error) throw new Error("Loading tournament counts failed: " + error.message);
      const rows = (data ?? []) as [number, number, number, boolean, boolean, boolean][];
      return new Map(rows.map(([id, rate, identity, gameChanger, legal, land]) => [id, { rate, identity, gameChanger, legal, land }]));
    });
  } catch (error) {
    logError({ area: "brackets.powerCatalog", error, level: "warning" });
    return new Map();
  }
}
