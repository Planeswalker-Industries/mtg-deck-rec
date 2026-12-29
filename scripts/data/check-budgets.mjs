#!/usr/bin/env node
// Judges a snapshot of the hosted database against docs/data/budgets.json. Exits 1 on a breach no open finding explains,
// or on a metric that went missing. docs/data/README.md says how to take the snapshot.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOURS_PER_DAY = 24;
const BYTES_PER_GB = 1e9;
const MS_PER_HOUR = 3_600_000;
/** What one arriving deck rewrites. */
const SERVING = ["commander_card_stats", "commander_card_scores", "commander_pair_pool", "commander_card_pairs"];

/**
 * The snapshot with the figures the limits need worked out from its totals. A table's counters don't say since when they
 * count, so their daily rate is the difference from an `earlier` snapshot: null without one, or when they started over.
 */
export function withRates(snap, earlier) {
  const writes = (table) => ["ins", "upd", "del"].reduce((sum, key) => sum + (snap.tables[table]?.[key] ?? 0), 0);
  const perDay = (total, hours) => Math.round((total / hours) * HOURS_PER_DAY);
  const decks = writes("corpus.decks");
  const queued = (one) => one?.tables["public.search_index_queue"]?.ins;
  const more = queued(snap) - queued(earlier);
  return {
    ...snap,
    derived: {
      db_gb: Math.round((snap.db_bytes / BYTES_PER_GB) * 100) / 100,
      serving_rows_per_corpus_deck: decks ? Math.round(SERVING.reduce((sum, table) => sum + writes(`public.${table}`), 0) / decks) : null,
      rescoring_ratio: Math.round(((snap.scores_partial.derived_scored ?? 0) / (snap.derived_pairs || 1)) * 100) / 100,
    },
    rate: {
      edhrec_rows_sent_per_day: perDay(snap.edhrec_rows_sent, snap.window_h),
      search_queue_docs_per_day: more >= 0 ? perDay(more, (new Date(snap.taken_at) - new Date(earlier.taken_at)) / MS_PER_HOUR) : null,
    },
  };
}

const NEEDS_EARLIER = "needs an earlier snapshot";

/** One verdict a limit: `ok`, `known` (its finding isn't done yet), `breach`, `missing` or NEEDS_EARLIER. */
export function judge(snap, limits, findings, earlier) {
  const open = new Set(findings.filter((finding) => finding.status !== "done").map((finding) => finding.id));
  const full = withRates(snap, earlier);
  return limits.map((limit) => {
    const value = limit.metric.split(".").reduce((at, key) => at?.[key], full) ?? null;
    const excused = limit.after !== null && open.has(limit.after);
    const verdict =
      limit.metric === "rate.search_queue_docs_per_day" && value === null
        ? NEEDS_EARLIER
        : value === null
          ? excused
            ? "known"
            : "missing"
          : Number(value) <= limit.max
            ? "ok"
            : excused
              ? "known"
              : "breach";
    return { ...limit, value, verdict };
  });
}

function main() {
  const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const snap = read(process.argv[2]);
  console.log(`${snap.window_h} h since ${snap.since}${snap.window_h < HOURS_PER_DAY ? " (under a day: the rates are unreliable)" : ""}`);
  const results = judge(
    snap,
    read(join(root, "docs/data/budgets.json")).limits,
    read(join(root, "docs/data/findings.json")).findings,
    process.argv[3] && read(process.argv[3]),
  );
  for (const { id, value, max, verdict, after } of results)
    console.log(
      `${id.padEnd(22)}${String(value).padStart(12)}  limit ${String(max).padStart(8)}  ${verdict}${verdict === "known" ? ` (${after})` : ""}`,
    );
  if (results.some(({ verdict }) => verdict === "breach" || verdict === "missing")) process.exitCode = 1;
}

const runAsScript = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (runAsScript) main();
