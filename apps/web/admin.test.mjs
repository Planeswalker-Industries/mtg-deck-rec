// What the admin panel's figures rest on: the "since" words, whose request is ours, and how a recommendation request's
// sample reaches a database without its migration. Runs with `node --test` (apps/web has no vitest) under tsx, which
// resolves the "@/" paths these files import.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { sinceWithin, utcDay } from "./src/components/admin/format.ts";
import { digestEmail } from "./src/lib/server/admin-alerts.ts";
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

test("the daily email carries each backup's receipt whole, on a line of its own, and says nothing without one", () => {
  const digest = {
    newUsers: 0,
    newDecks: 0,
    journeys: 0,
    openReports: 0,
    openErrors: 0,
    openWarnings: 0,
    failedRuns: 0,
    succeededRuns: 1,
    workerLastSeen: null,
    disabledSources: [],
  };
  const receipt = `taken 2026-12-29T03:00:12.345Z file 4_z27c88f1d_f200ec353a2187825 sha256 ${"ab".repeat(32)} rows 131433`;
  assert.ok(
    digestEmail({ ...digest, backups: [receipt] })
      .text.split("\n")
      .includes(`- ${receipt}`),
  );
  assert.ok(!digestEmail({ ...digest, backups: null }).text.includes("backed up"));
});
