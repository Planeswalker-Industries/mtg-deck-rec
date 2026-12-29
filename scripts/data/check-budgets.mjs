#!/usr/bin/env node
// Judges snapshots of the hosted database (scripts/data/metrics.sql) against docs/data/budgets.json:
//   node scripts/data/check-budgets.mjs later.json [earlier.json]
// Exits 1 on a breach no open finding explains, or on a metric that went missing.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SNAPSHOT_VERSION = 3;
const HOURS_PER_DAY = 24;
const MS_PER_HOUR = 3_600_000;
const BYTES_PER_GB = 1e9;
/** The crawl and the nightly rebuild come once a day, so a shorter window can miss either. An hour's slack for the clock. */
const MIN_WINDOW_HOURS = 23;
/** Below this many decks one commander's rewrite decides the ratio. */
const MIN_DECKS = 100;
/** What one arriving deck rewrites. */
const SERVING = ["commander_card_stats", "commander_card_scores", "commander_pair_pool", "commander_card_pairs"].map(
  (name) => `public.${name}`,
);
const WRITES = ["ins", "upd", "del"];

/** A figure that can't be worked out, and why. Never a number: a guess would pass or fail a limit. */
export class Unknown {
  constructor(reason) {
    this.reason = reason;
  }
}
const map = (value, change) => (value instanceof Unknown ? value : change(value));

/**
 * What the counters gained between two snapshots. Every rate comes from here, so what is divided and what it is divided by
 * were always counted over the same window. A counter that started over in between makes its figures Unknown: the total
 * after a reset says nothing about the window, even when it has already grown past the earlier one.
 */
export function between(later, earlier) {
  const missing = !earlier
    ? "needs an earlier snapshot"
    : [later, earlier].some((snap) => snap.version !== SNAPSHOT_VERSION)
      ? "a snapshot of another version"
      : null;
  const hours = missing ? 0 : (new Date(later.taken_at) - new Date(earlier.taken_at)) / MS_PER_HOUR;
  const problem = missing ?? (hours < MIN_WINDOW_HOURS ? `the snapshots are ${hours.toFixed(1)} h apart, under ${MIN_WINDOW_HOURS}` : null);
  const startedOver = (kind) =>
    problem ?? (later.counting_since[kind] !== earlier.counting_since[kind] ? `the ${kind} counters started over` : null);
  const gained = (now, before, reason) => (reason ? new Unknown(reason) : now < before ? new Unknown("a counter went down") : now - before);

  return {
    hours,
    /** Rows written to these tables, or only those `keys` count. */
    writes(names, keys = WRITES) {
      let reason = startedOver("tables");
      let sum = 0;
      for (const name of reason ? [] : names) {
        const [now, before] = [later, earlier].map((snap) => snap.counters.tables[name]);
        if (!now || !before) reason ??= `${name} is missing from a snapshot`;
        else if (now.oid !== before.oid) reason ??= `${name} was made again`;
        else if (WRITES.some((key) => now[key] < before[key])) reason ??= `${name}'s counters started over`;
        else sum += keys.reduce((rows, key) => rows + now[key] - before[key], 0);
      }
      return reason ? new Unknown(reason) : sum;
    },
    /**
     * A function's average over the calls in the window. The statistics drop their least used statements when they are
     * full: an entry that was there and is gone, or began again, took calls nobody can count with it.
     */
    perCall(fn, key) {
      const reason = startedOver("statements");
      if (reason) return new Unknown(reason);
      const [now, before] = [later, earlier].map((snap) => snap.counters.rpc?.[fn] ?? {});
      if (Object.entries(before).some(([id, entry]) => now[id]?.since !== entry.since))
        return new Unknown(`${fn}'s statistics were dropped to make room`);
      const gain = (of) => Object.entries(now).reduce((sum, [id, entry]) => sum + entry[of] - (before[id]?.[of] ?? 0), 0);
      const calls = gain("calls");
      return calls === 0 ? new Unknown("not called in the window") : gain(key) / calls;
    },
    /** A total over statements, so one dropped inside the window, seen by neither snapshot, would make it too low. */
    edhrecRows() {
      const reason =
        startedOver("statements") ??
        (later.counters.statements_dropped !== earlier.counters.statements_dropped ? "statements were dropped to make room" : null);
      return gained(later.counters.edhrec_rows_sent, earlier?.counters.edhrec_rows_sent, reason);
    },
    /** What the whole database did, which no dropped statement hides. For the ledger; no limit reads it. */
    database: () =>
      startedOver("tables")
        ? null
        : Object.fromEntries(Object.entries(later.counters.database).map(([key, now]) => [key, now - earlier.counters.database[key]])),
  };
}

/** The later snapshot, with every figure the limits name. */
export function figures(later, earlier) {
  const window = between(later, earlier);
  const perDay = (total) => map(total, (n) => Math.round((n / window.hours) * HOURS_PER_DAY));
  const decks = window.writes(["corpus.decks"]);
  return {
    ...later,
    db_gb: Math.round((later.db_bytes / BYTES_PER_GB) * 100) / 100,
    derived_rescoring: Math.round((later.last_24h.derived_pairs_scored / (later.derived_pairs || 1)) * 100) / 100,
    window: {
      serving_rows_per_corpus_deck: map(decks, (n) =>
        n < MIN_DECKS
          ? new Unknown(`${n} decks in the window, under ${MIN_DECKS}`)
          : map(window.writes(SERVING), (rows) => Math.round(rows / n)),
      ),
      search_queue_docs_per_day: perDay(window.writes(["public.search_index_queue"], ["ins"])),
      edhrec_rows_sent_per_day: perDay(window.edhrecRows()),
      swap_buffers_per_call: map(window.perCall("serving_swap_candidates", "buffers"), Math.round),
      tag_buffers_per_call: map(window.perCall("card_functional_tags", "buffers"), Math.round),
      power_rates_ms: map(window.perCall("bracket_power_rates", "ms"), Math.round),
    },
  };
}

/** One verdict a limit: `ok`, `known` (its finding isn't done yet), `breach`, `missing`, or `not judged` with the reason. */
export function judge(later, limits, findings, earlier) {
  const open = new Set(findings.filter((finding) => finding.status !== "done").map((finding) => finding.id));
  const full = figures(later, earlier);
  return limits.map((limit) => {
    const value = limit.metric.split(".").reduce((at, key) => at?.[key], full) ?? null;
    if (value instanceof Unknown) return { ...limit, value: null, verdict: "not judged", reason: value.reason };
    if (value !== null && Number(value) <= limit.max) return { ...limit, value, verdict: "ok" };
    const excused = limit.after !== null && open.has(limit.after);
    return {
      ...limit,
      value,
      verdict: excused ? "known" : value === null ? "missing" : "breach",
      ...(excused ? { reason: limit.after } : {}),
    };
  });
}

function main() {
  const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const [later, earlier] = process.argv.slice(2, 4).map(read);
  const { limits } = read(join(root, "docs/data/budgets.json"));
  const results = judge(later, limits, read(join(root, "docs/data/findings.json")).findings, earlier);
  for (const { id, value, max, verdict, reason } of results)
    console.log(
      `${id.padEnd(22)}${String(value ?? "-").padStart(12)}  limit ${String(max).padStart(8)}  ${verdict}${reason ? ` (${reason})` : ""}`,
    );
  if (results.some(({ verdict }) => verdict === "breach" || verdict === "missing")) process.exitCode = 1;
}

const runAsScript = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (runAsScript) main();
