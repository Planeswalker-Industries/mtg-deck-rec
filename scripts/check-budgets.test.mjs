import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { figures, judge, Unknown } from "./data/check-budgets.mjs";

const MS_PER_DAY = 86_400_000;
const RESET = "2026-12-01T00:00:00Z";
const table = (oid, ins, upd = 0, del = 0) => ({ oid, ins, upd, hot: 0, del });

/** A snapshot `days` after the first, with these totals. */
function snapshot(
  day,
  { decks = 0, stats = 0, queue = 0, calls = 0, buffers = 0, rows = 0, since = {}, oid = 1, entrySince = RESET, dropped = 0, ...rest } = {},
) {
  return {
    version: 3,
    taken_at: new Date(Date.UTC(2026, 11, 2) + day * MS_PER_DAY).toISOString(),
    counting_since: { tables: RESET, statements: RESET, ...since },
    counters: {
      tables: {
        "corpus.decks": table(2, decks),
        "public.commander_card_stats": table(oid, 0, stats),
        "public.commander_card_scores": table(3, 0),
        "public.commander_pair_pool": table(4, 0),
        "public.commander_card_pairs": table(5, 0),
        "public.search_index_queue": table(6, queue, 0, queue),
      },
      rpc: calls ? { serving_swap_candidates: { q1: { since: entrySince, calls, ms: 0, buffers } } } : {},
      database: { active_ms: 0 },
      edhrec_rows_sent: rows,
      statements_dropped: dropped,
    },
    db_bytes: 10e9,
    derived_pairs: 100,
    last_24h: { stats_s_per_batch: 10, derived_pairs_scored: 300 },
    age_h: { jobs: {}, full_scores: 5, dirty_queue: 0, removals_check: null },
    edhrec_unverified: 0,
    ...rest,
  };
}
const amplification = (later, earlier) => figures(later, earlier).window.serving_rows_per_corpus_deck;
const unknown = (value, reason) => {
  assert.ok(value instanceof Unknown, `expected no figure, got ${value}`);
  assert.match(value.reason, reason);
};

describe("write amplification", () => {
  it("divides what two snapshots gained, not the totals", () => {
    // 90,000 rows for 1,000 decks before the window; 40,000 for 200 inside it.
    assert.equal(amplification(snapshot(1, { decks: 1200, stats: 130_000 }), snapshot(0, { decks: 1000, stats: 90_000 })), 200);
  });

  it("is unknown after a reset, even when the counters have grown past the earlier ones", () => {
    const earlier = snapshot(0, { decks: 1000, stats: 90_000 });
    const grown = { decks: 5000, stats: 900_000 };
    unknown(amplification(snapshot(1, { ...grown, since: { tables: "2026-12-02T09:00:00Z" } }), earlier), /tables counters started over/);
    unknown(amplification(snapshot(1, { decks: 1200, stats: 10 }), earlier), /commander_card_stats's counters started over/);
    unknown(amplification(snapshot(1, { ...grown, oid: 99 }), earlier), /made again/);
  });

  it("is unknown without a whole day between the snapshots, or with too few decks in it", () => {
    unknown(amplification(snapshot(1, { decks: 5000 })), /needs an earlier/);
    unknown(amplification(snapshot(0.5, { decks: 5000 }), snapshot(0)), /12\.0 h apart/);
    unknown(amplification(snapshot(0, { decks: 5000 }), snapshot(1)), /-24\.0 h apart/);
    unknown(amplification(snapshot(1, { decks: 99, stats: 1 }), snapshot(0)), /99 decks/);
    unknown(amplification(snapshot(1, { decks: 5000 }), { ...snapshot(0), version: 1 }), /another version/);
  });
});

describe("rates over a window", () => {
  it("are a day's share of the same window", () => {
    const { window } = figures(snapshot(2, { queue: 5000, rows: 900 }), snapshot(0, { queue: 1000, rows: 100 }));
    assert.equal(window.search_queue_docs_per_day, 2000);
    assert.equal(window.edhrec_rows_sent_per_day, 400);
  });

  it("average the window's own calls, and the statements' reset leaves the tables' figures alone", () => {
    const earlier = snapshot(0, { calls: 100, buffers: 4_000_000, decks: 0 });
    assert.equal(figures(snapshot(1, { calls: 150, buffers: 4_050_000 }), earlier).window.swap_buffers_per_call, 1000);
    unknown(figures(snapshot(1, { calls: 100, buffers: 4_000_000 }), earlier).window.swap_buffers_per_call, /not called/);
    const reset = figures(
      snapshot(1, { calls: 900, buffers: 9e6, decks: 200, stats: 400, since: { statements: "2026-12-02T09:00:00Z" } }),
      earlier,
    );
    unknown(reset.window.swap_buffers_per_call, /statements counters started over/);
    assert.equal(reset.window.serving_rows_per_corpus_deck, 2);
  });
});

describe("statements dropped to make room", () => {
  const earlier = snapshot(0, { calls: 100, buffers: 1e6, rows: 100 });

  it("leave an average unknown when one of its entries began again, whatever it has counted since", () => {
    const again = { calls: 5000, buffers: 9e6, entrySince: "2026-12-02T12:00:00Z", dropped: 1 };
    unknown(figures(snapshot(1, again), earlier).window.swap_buffers_per_call, /dropped to make room/);
    unknown(figures(snapshot(1, { dropped: 1 }), earlier).window.swap_buffers_per_call, /dropped to make room/);
  });

  it("leave an average whose entries all stayed, and never a total, which could only be too low", () => {
    const { window } = figures(snapshot(1, { calls: 200, buffers: 1.5e6, rows: 200, dropped: 1 }), earlier);
    assert.equal(window.swap_buffers_per_call, 5000);
    unknown(window.edhrec_rows_sent_per_day, /dropped to make room/);
  });
});

describe("verdicts", () => {
  const limit = (metric, max, after = null) => ({ id: metric, metric, max, after });
  const verdict = (one, { status = "proposed", snap = snapshot(1), before } = {}) =>
    judge(snap, [one], [{ id: "F1", status }], before)[0].verdict;

  it("excuse a breach or a missing metric only while its finding is open", () => {
    assert.equal(verdict(limit("derived_rescoring", 1.2, "F1")), "known");
    assert.equal(verdict(limit("derived_rescoring", 1.2, "F1"), { status: "done" }), "breach");
    assert.equal(verdict(limit("age_h.removals_check", 26, "F1")), "known");
    assert.equal(verdict(limit("age_h.removals_check", 26, "F1"), { status: "done" }), "missing");
    assert.equal(verdict(limit("db_gb", 12)), "ok");
  });

  it("say there was nothing to measure, where that is normal, whatever its finding", () => {
    const quiet = snapshot(1, { last_24h: { stats_s_per_batch: null, derived_pairs_scored: 0 } });
    const one = { ...limit("last_24h.stats_s_per_batch", 30, "F1"), idle: "no stats pass" };
    for (const status of ["proposed", "done"]) {
      assert.equal(verdict(one, { snap: quiet, status }), "not judged");
      assert.equal(verdict({ ...one, max: 9 }, { status }), status === "done" ? "breach" : "known");
    }
  });

  it("say a rate isn't judged rather than pass it", () =>
    assert.equal(verdict(limit("window.search_queue_docs_per_day", 1)), "not judged"));

  it("judge the full rescore and the queue apart from the passes that run all day", () => {
    const stale = snapshot(1, { age_h: { jobs: { precompute_scores: 0.2 }, full_scores: 80, dirty_queue: 9, removals_check: 1 } });
    assert.equal(verdict(limit("age_h.jobs.precompute_scores", 30), { snap: stale }), "ok");
    assert.equal(verdict(limit("age_h.full_scores", 30), { snap: stale }), "breach");
    assert.equal(verdict(limit("age_h.dirty_queue", 4), { snap: stale }), "breach");
  });
});
