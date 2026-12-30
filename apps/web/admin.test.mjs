// What the admin panel's figures rest on: the "since" words, whose request is ours, and how a recommendation request's
// sample reaches a database without its migration. Runs with `node --test` (apps/web has no vitest) under tsx, which
// resolves the "@/" paths these files import.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { sinceWithin, utcDay } from "./src/components/admin/format.ts";
import { digestEmail, judgeLimits } from "./src/lib/server/admin-alerts.ts";
import { rereadAfter, topdeckRunsOf } from "./src/components/admin/pipeline.ts";
import { isOwnRequest } from "./src/lib/server/own-traffic.ts";
import { writeRecLatency } from "./src/lib/server/rec-latency.ts";
import { MISSING_FUNCTION } from "./src/lib/server/steps.ts";

test("a figure first recorded inside its window says since when", () => {
  assert.equal(sinceWithin("2026-12-21", "2026-11-27"), `since ${utcDay("2026-12-21")}`);
});

test("a figure recorded for the whole window, or with nothing known, says nothing", () => {
  assert.equal(sinceWithin("2026-11-27", "2026-11-27"), null);
  assert.equal(sinceWithin("2026-10-01", "2026-11-27"), null);
  assert.equal(sinceWithin(null, "2026-11-27"), null);
  assert.equal(sinceWithin(undefined, "2026-11-27"), null);
  assert.equal(sinceWithin("2026-12-21", undefined), null);
});

const { VERCEL_ENV } = process.env;
afterEach(() => {
  if (VERCEL_ENV === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = VERCEL_ENV;
});

test("in production our scripts' requests are ours and a browser's isn't", () => {
  process.env.VERCEL_ENV = "production";
  assert.equal(isOwnRequest(new Headers({ "user-agent": "SpellChasm/0.1" })), true);
  assert.equal(isOwnRequest(new Headers({ "user-agent": "Mozilla/5.0" })), false);
  assert.equal(isOwnRequest(null), false);
});

test("on a preview every request is ours, one that can't be read included", () => {
  process.env.VERCEL_ENV = "preview";
  assert.equal(isOwnRequest(new Headers({ "user-agent": "Mozilla/5.0" })), true);
  assert.equal(isOwnRequest(null), true);
});

/** A database that answers each call with the next of `errors`, and keeps what it was sent. */
function database(...errors) {
  const sent = [];
  return {
    sent,
    rpc: async (name, args) => {
      sent.push([name, args]);
      return { error: errors[sent.length - 1] ?? null };
    },
  };
}
const MISSING = { code: MISSING_FUNCTION, message: "Could not find the function" };
const FAILED = ["record_rec_latency", { p_route: "swap", p_ms: 13, p_ok: false }];
const GAVE_UP = ["record_rec_latency", { ...FAILED[1], p_gave_up: true }];

test("only a last try that failed says so, in one call", async () => {
  const answered = database();
  await writeRecLatency(answered, "swap", 12.6, "answered");
  assert.deepEqual(answered.sent, [["record_rec_latency", { p_route: "swap", p_ms: 13, p_ok: true }]]);
  const retried = database();
  await writeRecLatency(retried, "swap", 12.6, "retried");
  assert.deepEqual(retried.sent, [FAILED]);
  const gaveUp = database();
  assert.equal(await writeRecLatency(gaveUp, "swap", 12.6, "gaveUp"), null);
  assert.deepEqual(gaveUp.sent, [GAVE_UP]);
});

test("a database without the migration still counts the failure", async () => {
  const db = database(MISSING);
  assert.equal(await writeRecLatency(db, "swap", 12.6, "gaveUp"), null);
  assert.deepEqual(db.sent, [GAVE_UP, FAILED]);
});

test("any other error is returned, not tried again", async () => {
  const down = { code: "57014", message: "canceling statement due to statement timeout" };
  const db = database(down);
  assert.equal(await writeRecLatency(db, "swap", 12.6, "gaveUp"), down);
  assert.equal(db.sent.length, 1);
  const without = database(MISSING);
  assert.equal(await writeRecLatency(without, "swap", 12.6, "retried"), MISSING);
  assert.equal(without.sent.length, 1);
});

test("the daily email names each database limit that is broken, and is quiet about the rest", () => {
  // Limits without a finding of their own, so that closing one changes nothing here.
  const quiet = { newUsers: 0, newDecks: 0, journeys: 0, openReports: 0, openErrors: 0, openWarnings: 0, failedRuns: 0, succeededRuns: 9 };
  const digest = { ...quiet, workerLastSeen: null, disabledSources: [] };
  const fine = digestEmail({ ...digest, limits: { "scores-age-h": 30, "catalog-age-h": 0 } });
  assert.match(fine.subject, /all quiet$/);
  assert.doesNotMatch(fine.text, /limits/);
  // A database without the migration sends none.
  assert.match(digestEmail(digest).subject, /all quiet$/);

  const over = digestEmail({ ...digest, limits: { "scores-age-h": 30.1, "catalog-age-h": 43, "db-size-gb": 11 } });
  assert.match(over.subject, /2 to look at$/);
  assert.match(over.text, /Database limits broken:\n- scores-age-h: 30\.1, limit 30\n- catalog-age-h: 43, limit 42/);
});

test("a day with no stats pass is said, as neither quick nor broken", () => {
  const { broken, noted } = judgeLimits({ "stats-batch-seconds": null });
  assert.deepEqual(broken, []);
  assert.deepEqual(noted, ["stats-batch-seconds: not judged (no stats pass in 24 hours)"]);
});

test("a limit that can't be read, or that nobody knows, needs a look", () => {
  assert.deepEqual(judgeLimits({ "scores-age-h": null }).broken, ["scores-age-h: couldn't be read"]);
  assert.equal(judgeLimits({ "renamed-limit": 1 }).broken.length, 1);
});

/** A look at the newest runs: TopDeck's fetch, and the collation with the counts it recorded (none while it runs). */
const look = (live, [fetchId, fetchStatus], [collationId, metrics] = [90, null]) => ({
  live,
  topdeck: topdeckRunsOf([
    { job: "corpus_collate", id: collationId, status: metrics ? "succeeded" : "running", metrics },
    { job: "topdeck_entries", id: fetchId, status: fetchStatus, metrics: null },
  ]),
});
const HELD = [7, "succeeded"];

test("TopDeck's counts are read again when its fetch starts, ends or fails, and with everything once nothing runs", () => {
  assert.equal(rereadAfter(look(true, HELD), look(true, [8, "running"])), "topdeck");
  for (const end of ["succeeded", "failed", "abandoned"]) {
    assert.equal(rereadAfter(look(true, [8, "running"]), look(true, [8, end])), "topdeck", `${end}, while another job runs`);
    assert.equal(rereadAfter(look(true, [8, "running"]), look(false, [8, end])), "everything", `${end}, the last to settle`);
  }
  // A whole fetch went by in a hidden tab, which doesn't poll.
  assert.equal(rereadAfter(look(false, HELD), look(false, [8, "failed"])), "topdeck");
  // The first one there ever was.
  assert.equal(rereadAfter({ live: true, topdeck: topdeckRunsOf([]) }, look(true, [1, "running"])), "topdeck");
});

test("TopDeck's counts are read again once a collation moved its decks, while other jobs go on", () => {
  const running = look(true, HELD, [91, null]);
  // Added or changed, no longer passing our rule, or taken away by TopDeck.
  const counts = { "topdeck.written": 0, "topdeck.removed": 0, "topdeck.gone": 0 };
  for (const count of Object.keys(counts))
    assert.equal(rereadAfter(running, look(true, HELD, [91, { ...counts, [count]: 3 }])), "topdeck", count);
  assert.equal(rereadAfter(running, look(true, HELD, [91, counts])), null);
  // Read once for each, not at every look after it, nor when the next collation leaves them alone.
  const moved = look(true, HELD, [91, { "topdeck.written": 12 }]);
  assert.equal(rereadAfter(moved, moved), null);
  assert.equal(rereadAfter(moved, look(true, HELD, [92, { "archidekt.written": 700, "topdeck.written": 0 }])), null);
  assert.equal(rereadAfter(running, look(true, HELD, [91, { "archidekt.written": 700 }])), null);
});

test("another job's end, or the first read of the runs, doesn't have TopDeck counted again", () => {
  const quiet = look(true, HELD);
  assert.equal(rereadAfter({ ...quiet, live: false }, quiet), null);
  assert.equal(rereadAfter({ live: true, topdeck: topdeckRunsOf(undefined) }, look(true, HELD, [91, { "topdeck.written": 12 }])), null);
});
