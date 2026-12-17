/**
 * The EASE speed gate (T125): times the deck affinity read, and with a secret key the Add, Swap and Fix steps, for
 * popular commanders, rare ones (an own model at the fewest decks) and ones under the model floor (the colour model),
 * cold (the first request touching a commander in this process) and warm (repeats). One run measures whatever
 * `app_config.ease.enabled` says, so the gate is two runs, one each way, the second compared with `--against`.
 *
 * Locally, against a database holding the EASE models, with the switch flipped between runs:
 *   cd apps/web && yarn tsx --env-file=.env.local scripts/ease-latency-check.ts --out off.json
 *   cd apps/web && yarn tsx --env-file=.env.local scripts/ease-latency-check.ts --out on.json --against off.json
 *
 * Against a deployment it reads the affinity step only, through the publishable key, and writes nothing: give it the
 * project's URL and publishable key and no `SUPABASE_SECRET_KEY` (it stops if one is set for a non-local URL).
 * Before activation that run is the baseline; after `ease.enabled` it is the candidate:
 *   cd apps/web && NEXT_PUBLIC_SUPABASE_URL=… NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=… yarn tsx scripts/ease-latency-check.ts --out base.json
 * `--compare off1.json,off2.json on1.json,on2.json` gates saved runs, each side pooled, without new requests.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { defaultIncludeGameChangers } from "@mtg/core/commander";
import type { Bracket, CardId, RecContext } from "@mtg/core/contract";
import { getAddSuggestions, getFix, getSwapSuggestions } from "../src/lib/server/recs";
import { createPublicClient, type PublicClient } from "../src/lib/server/supabase";

/** Commanders per category and cold step: 10 gives each cold p95 30 samples and keeps a local run near two minutes. */
const DEFAULT_PER_CATEGORY = 10;
/** Repeats per step on the warm commanders: enough that a warm p95 isn't one sample. */
const DEFAULT_WARM_REPEATS = 4;
/** `app_config.ease.minDecks` at release: a key with this many decks gets its own model (the payload confirms it). */
const EXPECTED_MIN_DECKS = 20;
/** Rare commanders sit just over the floor: an own model fitted on the fewest decks. */
const RARE_SPAN_DECKS = 10;
/** Under the floor, keys with at least this many decks, so their stats make a deck of real size. */
const COLOUR_MIN_DECKS = 3;
/** A Commander deck's 99, taken from the key's most played cards. */
const DECK_CARDS = 99;
/** The bracket every request asks for: the middle, where Game Changers are off by default. */
const BRACKET: Bracket = 3;
/** Swap returns this many candidates, as the swap view asks for. */
const SWAP_LIMIT = 12;
/** The share of samples under a percentile line. */
const P95 = 0.95;
const P50 = 0.5;
/** Speed gate (plan 2026-12-16 T125): warm p95 up at most 15%, cold affinity up 100 ms, cold end to end up 20%. */
const WARM_RISE_MAX = 0.15;
const COLD_AFFINITY_RISE_MAX_MS = 100;
const COLD_E2E_RISE_MAX = 0.2;
const MS_DECIMALS = 1;
const BYTES_PER_KB = 1024;
const PERCENT = 100;

const STEPS = ["affinity", "add", "swap", "fix"] as const;
type Step = (typeof STEPS)[number];
const CATEGORIES = ["popular", "rare", "colour"] as const;
type Category = (typeof CATEGORIES)[number];
/** What the affinity read carried: no `ease` field (switched off), JSON null (no model), or the model's kind. */
type EaseKind = "absent" | "null" | "own" | "colour";

interface Commander {
  keyId: number;
  ids: number[];
  decks: number;
  category: Category;
}
interface Sample {
  category: Category;
  keyId: number;
  step: Step;
  phase: "cold" | "warm";
  ms: number;
  error?: string;
  bytes?: number;
  rows?: number;
  ease?: EaseKind;
}
interface Run {
  url: string;
  at: string;
  mode: "enabled" | "disabled" | "mixed";
  endToEnd: boolean;
  samples: Sample[];
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const percentile = (values: readonly number[], q: number) => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;
};
const ms = (v: number) => (Number.isFinite(v) ? v.toFixed(MS_DECIMALS) : "-");

async function statsRows(db: PublicClient, category: Category, count: number) {
  let query = db.from("commander_stats").select("commander_key_id, deck_count");
  if (category === "popular") query = query.order("deck_count", { ascending: false });
  else if (category === "rare")
    query = query
      .gte("deck_count", EXPECTED_MIN_DECKS)
      .lt("deck_count", EXPECTED_MIN_DECKS + RARE_SPAN_DECKS)
      .order("deck_count");
  else query = query.gte("deck_count", COLOUR_MIN_DECKS).lt("deck_count", EXPECTED_MIN_DECKS).order("deck_count", { ascending: false });
  const { data, error } = await query.order("commander_key_id").limit(count);
  if (error) throw new Error(`Reading ${category} commanders failed: ${error.message}`);
  return data;
}

async function commanders(db: PublicClient, category: Category, count: number): Promise<Commander[]> {
  const stats = await statsRows(db, category, count);
  const { data, error } = await db
    .from("commander_keys")
    .select("id, commander_1, commander_2")
    .in(
      "id",
      stats.map((s) => s.commander_key_id),
    );
  if (error) throw new Error(`Reading commander keys failed: ${error.message}`);
  const keys = new Map(data.map((k) => [k.id, k]));
  return stats.flatMap((s) => {
    const key = keys.get(s.commander_key_id);
    if (!key) return [];
    const ids = key.commander_2 === null ? [key.commander_1] : [key.commander_1, key.commander_2];
    return [{ keyId: key.id, ids, decks: s.deck_count, category }];
  });
}

async function deckFor(db: PublicClient, commander: Commander): Promise<RecContext> {
  const { data, error } = await db
    .from("commander_card_stats")
    .select("card_id")
    .eq("commander_key_id", commander.keyId)
    .order("inclusion_shrunk", { ascending: false })
    .order("card_id")
    .limit(DECK_CARDS + commander.ids.length);
  if (error) throw new Error(`Reading key ${commander.keyId}'s cards failed: ${error.message}`);
  const cards = data
    .map((r) => r.card_id)
    .filter((id) => !commander.ids.includes(id))
    .slice(0, DECK_CARDS);
  return {
    deck: {
      commanders: commander.ids as CardId[],
      cards: cards.map((id) => ({ cardId: id as CardId, quantity: 1, section: "main" as const })),
    },
    bracket: BRACKET,
    bracketSource: "user",
    includeGameChangers: defaultIncludeGameChangers(BRACKET),
    ownership: null,
  };
}

function easeKind(value: unknown): EaseKind {
  if (!value || typeof value !== "object" || !("ease" in value)) return "absent";
  const ease = (value as { ease: unknown }).ease;
  if (ease === null) return "null";
  return (ease as { colour?: unknown }).colour === true ? "colour" : "own";
}

/** The read Add and Fix make (`loadServedAdds`): the deck's pairs, its card weights, neighbours and EASE rows. */
async function affinity(db: PublicClient, context: RecContext): Promise<Omit<Sample, "category" | "keyId" | "step" | "phase">> {
  const mainIds = context.deck.cards.map((c) => c.cardId);
  const start = performance.now();
  const { data, error } = await db.rpc("serving_deck_affinity", {
    p_commander_ids: [...context.deck.commanders],
    p_card_ids: mainIds,
    p_exclude: [...context.deck.commanders, ...mainIds],
    p_allow_game_changers: context.includeGameChangers,
  });
  const elapsed = performance.now() - start;
  if (error) return { ms: elapsed, error: error.message };
  const ease = easeKind(data);
  const rows = ease === "own" || ease === "colour" ? (data as { ease: { rows: unknown[] } }).ease.rows.length : undefined;
  return { ms: elapsed, bytes: JSON.stringify(data).length, ease, ...(rows === undefined ? {} : { rows }) };
}

async function timed(run: () => Promise<unknown>): Promise<{ ms: number; error?: string }> {
  const start = performance.now();
  try {
    await run();
    return { ms: performance.now() - start };
  } catch (error) {
    return { ms: performance.now() - start, error: error instanceof Error ? error.message : String(error) };
  }
}

function step(db: PublicClient, name: Step, context: RecContext) {
  const cards = context.deck.cards;
  switch (name) {
    case "affinity":
      return affinity(db, context);
    case "add":
      return timed(() => getAddSuggestions(db, { context }));
    case "swap":
      // The deck's least played card: the one a player most often swaps out.
      return timed(() => getSwapSuggestions(db, { context, targetCardId: cards[cards.length - 1]!.cardId, limit: SWAP_LIMIT }));
    case "fix":
      return timed(() => getFix(db, { context }));
  }
}

function summarize(run: Run) {
  console.log(`\n${run.mode} — ${run.url} — ${run.at}`);
  console.log("step      phase  n    p50 ms   p95 ms  errors");
  for (const s of STEPS)
    for (const phase of ["cold", "warm"] as const) {
      const rows = run.samples.filter((x) => x.step === s && x.phase === phase);
      if (rows.length === 0) continue;
      const ok = rows.filter((x) => !x.error).map((x) => x.ms);
      console.log(
        `${s.padEnd(9)} ${phase.padEnd(6)} ${String(rows.length).padEnd(4)} ${ms(percentile(ok, P50)).padStart(7)} ${ms(percentile(ok, P95)).padStart(8)}  ${rows.length - ok.length}`,
      );
    }
  console.log("\naffinity payload by category (KB: median / max; EASE kinds seen)");
  for (const c of CATEGORIES) {
    const rows = run.samples.filter((x) => x.step === "affinity" && x.category === c && x.bytes !== undefined);
    if (rows.length === 0) continue;
    const kb = rows.map((x) => x.bytes! / BYTES_PER_KB);
    const kinds = [...new Set(rows.map((x) => x.ease))].join(", ");
    const p95 = percentile(
      rows.filter((x) => x.phase === "cold").map((x) => x.ms),
      P95,
    );
    console.log(`${c.padEnd(8)} ${ms(percentile(kb, P50))} / ${ms(Math.max(...kb))}  cold p95 ${ms(p95)} ms  [${kinds}]`);
  }
}

/** Gate lines for `candidate` against `base`; true when every line passes. */
function gate(base: Run, candidate: Run): boolean {
  const at = (q: number) => (run: Run, s: Step, phase: "cold" | "warm") =>
    percentile(
      run.samples.filter((x) => x.step === s && x.phase === phase && !x.error).map((x) => x.ms),
      q,
    );
  const p95 = at(P95);
  const p50 = at(P50);
  const errors = (run: Run) => run.samples.filter((x) => x.error).length;
  let pass = true;
  const line = (label: string, ok: boolean, detail: string) => {
    console.log(`${ok ? "pass" : "FAIL"}  ${label}: ${detail}`);
    pass &&= ok;
  };
  const rise = (b: number, c: number) => `${c >= b ? "+" : ""}${(((c - b) / b) * PERCENT).toFixed(MS_DECIMALS)}%`;
  const signed = (v: number) => `${v >= 0 ? "+" : ""}${ms(v)}`;
  console.log(`\nspeed gate: ${candidate.mode} against ${base.mode}`);
  // The warm gate is on whole recommendations; a run without them (a deployment) gates the affinity read instead.
  const endToEnd = base.endToEnd && candidate.endToEnd;
  for (const s of STEPS.filter((x) => (x === "affinity") !== endToEnd)) {
    const b = p95(base, s, "warm");
    const c = p95(candidate, s, "warm");
    if (Number.isNaN(b) || Number.isNaN(c)) continue;
    line(`${s} warm p95`, c <= b * (1 + WARM_RISE_MAX), `${ms(b)} → ${ms(c)} ms (${rise(b, c)})`);
  }
  const ba = p95(base, "affinity", "cold");
  const ca = p95(candidate, "affinity", "cold");
  line("affinity cold p95", ca - ba <= COLD_AFFINITY_RISE_MAX_MS, `${ms(ba)} → ${ms(ca)} ms (${signed(ca - ba)} ms)`);
  for (const s of STEPS.filter((x) => x !== "affinity")) {
    const b = p95(base, s, "cold");
    const c = p95(candidate, s, "cold");
    if (Number.isNaN(b) || Number.isNaN(c)) continue;
    line(`${s} cold p95`, c <= b * (1 + COLD_E2E_RISE_MAX), `${ms(b)} → ${ms(c)} ms (${rise(b, c)})`);
  }
  line("errors", errors(candidate) <= errors(base), `${errors(base)} → ${errors(candidate)}`);
  // Medians, for reading the p95 lines: a tail that moves while its median holds is usually noise in the host.
  for (const s of STEPS)
    for (const phase of ["cold", "warm"] as const) {
      const b = p50(base, s, phase);
      const c = p50(candidate, s, phase);
      if (!Number.isNaN(b) && !Number.isNaN(c)) console.log(`info  ${s} ${phase} p50: ${ms(b)} → ${ms(c)} ms (${rise(b, c)})`);
    }
  return pass;
}

async function main() {
  const compare = arg("compare");
  if (compare) {
    // Gate saved runs without new requests: --compare base.json[,base2.json…] candidate.json[,candidate2.json…]. Runs on
    // one side are pooled: alternating several runs each way keeps one noisy run from deciding a p95.
    const [base, candidate] = [compare, process.argv[process.argv.indexOf("--compare") + 2]!].map((files) => {
      const runs = files.split(",").map((file) => JSON.parse(readFileSync(file, "utf8")) as Run);
      return { ...runs[0]!, at: runs.map((r) => r.at).join(", "), samples: runs.flatMap((r) => r.samples) };
    });
    summarize(base!);
    summarize(candidate!);
    if (!gate(base!, candidate!)) process.exitCode = 1;
    return;
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const local = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);
  const endToEnd = Boolean(process.env.SUPABASE_SECRET_KEY);
  if (endToEnd && !local) throw new Error("Against a deployment this check reads only: unset SUPABASE_SECRET_KEY.");
  const perCategory = Number(arg("per-category") ?? DEFAULT_PER_CATEGORY);
  const warmRepeats = Number(arg("warm") ?? DEFAULT_WARM_REPEATS);
  const steps: readonly Step[] = endToEnd ? STEPS : ["affinity"];
  const db = createPublicClient();

  // Per category: one warm-up commander, then one set per cold step; warm repeats run on the affinity set.
  const sets = new Map<Category, Commander[]>();
  for (const c of CATEGORIES) sets.set(c, await commanders(db, c, 1 + perCategory * steps.length));
  const decks = new Map<number, RecContext>();
  for (const list of sets.values()) for (const k of list) decks.set(k.keyId, await deckFor(db, k));

  const warmUp = sets.get("popular")![0]!;
  for (const s of steps) await step(db, s, decks.get(warmUp.keyId)!);

  const samples: Sample[] = [];
  for (const [category, list] of sets) {
    const rest = category === "popular" ? list.slice(1) : list;
    for (const [i, s] of steps.entries()) {
      for (const k of rest.slice(i * perCategory, (i + 1) * perCategory)) {
        samples.push({ category, keyId: k.keyId, step: s, phase: "cold", ...(await step(db, s, decks.get(k.keyId)!)) });
      }
    }
    for (const k of rest.slice(0, perCategory))
      for (let r = 0; r < warmRepeats; r++)
        for (const s of steps)
          samples.push({ category, keyId: k.keyId, step: s, phase: "warm", ...(await step(db, s, decks.get(k.keyId)!)) });
    console.log(`${category}: ${rest.length} commanders (${rest.map((k) => k.decks).join(", ")} decks)`);
  }

  const kinds = new Set(samples.flatMap((x) => (x.ease ? [x.ease === "absent" ? "disabled" : "enabled"] : [])));
  const run: Run = {
    url: local ? url : new URL(url).host,
    at: new Date().toISOString(),
    mode: kinds.size === 1 ? ([...kinds][0] as Run["mode"]) : "mixed",
    endToEnd,
    samples,
  };
  summarize(run);
  const out = arg("out");
  if (out) writeFileSync(out, JSON.stringify(run));
  const against = arg("against");
  if (against && !gate(JSON.parse(readFileSync(against, "utf8")) as Run, run)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
