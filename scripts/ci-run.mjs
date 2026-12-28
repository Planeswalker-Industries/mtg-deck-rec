#!/usr/bin/env node
// What CI decides about a run: whether an earlier full run already validated exactly this code, whether every part of
// this one passed, and what it cost. `.github/workflows/ci.yml` calls the commands at the bottom.

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WORKFLOW_PATH = ".github/workflows/ci.yml";
const RECORD_VERSION = 1;
const HOUR_MS = 3_600_000;
/**
 * The git tree pins the code, tests, lockfile and workflow, and the runner image pins Node, Docker and the browser's
 * libraries. What is left floats (action major tags, Go's patch version, base images), so a result also ages out.
 */
export const REUSE_MAX_AGE_HOURS = 24;
/** Runs whose tested tree can be read back from their commit; a pull request's run reports its branch's head instead. */
const SOURCE_EVENTS = new Set(["push", "merge_group"]);

const imageOf = (env) => (env.ImageOS && env.ImageVersion ? `${env.ImageOS}/${env.ImageVersion}` : null);

/** Why an earlier run's result can't stand in for `candidate`; empty when it can. Anything unknown is a reason. */
export function reuseProblems(candidate, { record, run, runTree }, now) {
  const problems = [];
  const need = (ok, why) => ok || problems.push(why);
  need(candidate.tree && record?.tree === candidate.tree, "the recorded tree differs");
  need(candidate.tree && runTree === candidate.tree, "the tree that run's commit holds differs");
  need(record?.version === RECORD_VERSION && record.full === true, "not the record of a full run");
  need(record?.runId === run?.id, "the record names another run");
  need(run?.path === WORKFLOW_PATH && SOURCE_EVENTS.has(run.event), "not a push or merge queue run of CI");
  need(run?.repository && run.headRepository === run.repository, "run from another repository");
  need(run?.status === "completed" && run.conclusion === "success", "that run did not pass");
  need(
    candidate.image && record?.images?.length > 0 && record.images.every((image) => image === candidate.image),
    "the runner image differs",
  );
  const age = now - Date.parse(record?.at);
  need(age >= 0 && age <= REUSE_MAX_AGE_HOURS * HOUR_MS, `older than ${REUSE_MAX_AGE_HOURS} hours`);
  return problems;
}

/** What is wrong with a run, from each job's result: everything ran and passed, or nothing ran because a proof was reused. */
export function verdictProblems(needs, reused, until, now) {
  const { plan, ...work } = needs;
  if (plan?.result !== "success") return [`plan: ${plan?.result ?? "missing"}`];
  if (Object.keys(work).length === 0) return ["no jobs to judge"];
  // A re-run of this job alone keeps the plan's old answer, so the proof's age is asked again.
  if (reused && !(now <= Date.parse(until))) return ["the reused result has aged out: run every job again"];
  const wanted = reused ? "skipped" : "success";
  return Object.entries(work)
    .filter(([, job]) => job.result !== wanted)
    .map(([name, job]) => `${name}: ${job.result}, expected ${wanted}`);
}

/** Wall-clock and summed minutes of the finished jobs, the longest first. */
export function runCost(jobs) {
  const done = jobs
    .filter((job) => job.completed_at && job.conclusion !== "skipped")
    .map((job) => ({ name: job.name, from: Date.parse(job.started_at), to: Date.parse(job.completed_at) }));
  const minutes = (ms) => ms / 60_000;
  const wall = done.length ? Math.max(...done.map((j) => j.to)) - Math.min(...done.map((j) => j.from)) : 0;
  return {
    wall: minutes(wall),
    runner: done.reduce((sum, job) => sum + minutes(job.to - job.from), 0),
    jobs: done.map((job) => ({ name: job.name, minutes: minutes(job.to - job.from) })).sort((a, b) => b.minutes - a.minutes),
  };
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const api = (path) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
const say = (text) => {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};
const output = (name, value) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
const recordName = (tree) => `ci-record-${tree}`;

function findReusable(repo, candidate) {
  const { artifacts } = api(`repos/${repo}/actions/artifacts?name=${recordName(candidate.tree)}&per_page=20`);
  for (const artifact of artifacts.filter((a) => !a.expired)) {
    const raw = api(`repos/${repo}/actions/runs/${artifact.workflow_run.id}`);
    const run = {
      id: raw.id,
      path: raw.path,
      event: raw.event,
      status: raw.status,
      conclusion: raw.conclusion,
      repository: raw.repository?.full_name,
      headRepository: raw.head_repository?.full_name,
    };
    const dir = mkdtempSync(join(tmpdir(), "ci-record-"));
    execFileSync("gh", ["run", "download", String(run.id), "--repo", repo, "--name", artifact.name, "--dir", dir]);
    const record = JSON.parse(readFileSync(join(dir, "record.json"), "utf8"));
    const runTree = api(`repos/${repo}/git/commits/${raw.head_sha}`).tree.sha;
    const problems = reuseProblems(candidate, { record, run, runTree }, Date.now());
    if (problems.length === 0)
      return { url: raw.html_url, until: new Date(Date.parse(record.at) + REUSE_MAX_AGE_HOURS * HOUR_MS).toISOString() };
    say(`Run ${run.id} can't be reused: ${problems.join("; ")}.`);
  }
  return null;
}

const COMMANDS = {
  /** Sets `reuse`: true only with proof. An error looking for it means a full run, never a pass. */
  plan() {
    const candidate = { tree: git("rev-parse", "HEAD^{tree}"), image: imageOf(process.env) };
    let run = null;
    if (process.env.MAY_REUSE === "true") {
      try {
        run = findReusable(process.env.GITHUB_REPOSITORY, candidate);
      } catch (error) {
        say(`Looking for an earlier run failed, so everything runs: ${error.message.split("\n")[0]}`);
      }
    }
    say(
      run
        ? `Tree \`${candidate.tree}\` passed a full run on the same runner image: ${run.url}. Nothing runs again.`
        : `Full run of tree \`${candidate.tree}\`.`,
    );
    output("reuse", Boolean(run));
    output("until", run?.until ?? "");
  },
  image() {
    const image = imageOf(process.env);
    if (process.argv[3]) {
      mkdirSync(dirname(process.argv[3]), { recursive: true });
      writeFileSync(process.argv[3], `${image}\n`);
    }
    output("image", image);
  },
  verdict() {
    const problems = verdictProblems(JSON.parse(process.env.NEEDS), process.env.REUSED === "true", process.env.REUSED_UNTIL, Date.now());
    for (const problem of problems) console.log(`::error::${problem}`);
    if (problems.length > 0) process.exitCode = 1;
  },
  /** Proof of a full run, kept as an artifact named after its tree. Only reached once every check has passed. */
  record() {
    const [, , , out, reports] = process.argv;
    const needs = JSON.parse(process.env.NEEDS);
    const shards = readdirSync(reports).map((dir) => readFileSync(join(reports, dir, "image.txt"), "utf8").trim());
    const own = Object.values(needs).flatMap((job) => (job.outputs?.image ? [job.outputs.image] : []));
    const tree = git("rev-parse", "HEAD^{tree}");
    const record = {
      version: RECORD_VERSION,
      full: true,
      tree,
      images: [...new Set([...own, ...shards])],
      runId: Number(process.env.GITHUB_RUN_ID),
      event: process.env.GITHUB_EVENT_NAME,
      at: new Date().toISOString(),
    };
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "record.json"), `${JSON.stringify(record, null, 2)}\n`);
    output("name", recordName(tree));
  },
  cost() {
    const { jobs } = api(
      `repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}/attempts/${process.env.GITHUB_RUN_ATTEMPT}/jobs?per_page=100`,
    );
    const cost = runCost(jobs);
    say(`\n**${cost.wall.toFixed(1)} min** wall-clock, **${cost.runner.toFixed(1)} runner-minutes**, before this job.\n`);
    say("| Job | Minutes |\n|---|---|");
    for (const job of cost.jobs) say(`| ${job.name} | ${job.minutes.toFixed(1)} |`);
  },
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = COMMANDS[process.argv[2]];
  if (!command) throw new Error(`Usage: ci-run.mjs ${Object.keys(COMMANDS).join(" | ")}`);
  command();
}
