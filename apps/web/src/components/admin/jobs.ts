import {
  WORKER_DUTIES,
  crawlDuty,
  crawlDutySource,
  lateSince,
  type NextRun,
  type SwitchableSource,
  type WorkerDuty,
} from "@mtg/core/worker";
import { ADMIN_RETIRED_SYNC_JOBS, ADMIN_SYNC_JOBS, type AdminSyncJob, type AdminSyncRun, type AdminSyncStatus } from "@/lib/admin/types";
import type { Tone } from "./console/status";
import { capital, elapsed, upcoming } from "./format";

/** What the worker does, in the words every console screen uses for it, and how its runs read. */

export const JOB_LABEL: Record<AdminSyncJob, string> = {
  scryfall_catalog: "Scryfall catalog",
  scryfall_printings: "Scryfall printings",
  oracle_tags: "Tagger tags",
  corpus_aggregate: "Deck corpus",
  archidekt_crawl: "Archidekt crawl (retired)",
  precon_import: "Precon import (retired)",
  vote_aggregate: "Vote aggregate (retired)",
  edhrec_stats: "EDHREC stats (retired)",
  spellbook_combos: "Spellbook combos",
  corpus_collate: "Corpus collation",
  edhrec_pages: "EDHREC import",
  precompute_commanders: "Commander stats",
  precompute_baseline: "Nightly baseline",
  precompute_scores: "Commander scores",
  precompute_substitutes: "Card substitutes",
  precompute_roles: "Card roles",
  precompute_combos: "Combo pieces",
  precompute_pairs: "Card pairs",
  precompute_global_pairs: "Card pairs, all decks",
  topdeck_entries: "TopDeck sync",
  precompute_ease: "EASE models",
  precompute_grade: "Card grade inputs",
  manapool_prices: "Mana Pool prices",
  cardkingdom_prices: "Card Kingdom prices",
  player_backup: "Player data backup",
};

export const STATUS_LABEL: Record<AdminSyncStatus, string> = {
  running: "Running",
  succeeded: "Ran",
  skipped_unchanged: "Nothing new",
  failed: "Failed",
  failed_sanity: "Failed its check",
  abandoned: "Cut short",
};

const STATUS_TONE: Record<AdminSyncStatus, Tone> = {
  running: "live",
  succeeded: "ok",
  skipped_unchanged: "off",
  failed: "bad",
  failed_sanity: "bad",
  abandoned: "warn",
};

/** The sync job each of the worker's duties records its runs as. */
export const DUTY_JOB: Record<WorkerDuty, AdminSyncJob> = {
  collate: "corpus_collate",
  baseline: "precompute_baseline",
  scores: "precompute_scores",
  global_pairs: "precompute_global_pairs",
  edhrec: "edhrec_pages",
  topdeck: "topdeck_entries",
};
const DUTY_OF_JOB = new Map(WORKER_DUTIES.map((duty) => [DUTY_JOB[duty], duty]));

/** The outside sources a refusal can switch off. */
export const SOURCE_NAME: Record<SwitchableSource, string> = {
  archidekt: "Archidekt",
  topdeck: "TopDeck",
  edhrec: "EDHREC",
  manapool: "Mana Pool",
  cardkingdom: "Card Kingdom",
};
/** The job each one's runs are recorded as; the crawl keeps its own runs. */
export const SOURCE_JOB: Record<Exclude<SwitchableSource, "archidekt">, AdminSyncJob> = {
  topdeck: "topdeck_entries",
  edhrec: "edhrec_pages",
  manapool: "manapool_prices",
  cardkingdom: "cardkingdom_prices",
};

/** The jobs with no Run now of their own: the syncs, and the steps a collation runs. */
export const OTHER_JOBS = ADMIN_SYNC_JOBS.filter((job) => !ADMIN_RETIRED_SYNC_JOBS.has(job) && !DUTY_OF_JOB.has(job));
/** The duty that would run this job again, or null when it has none of its own. */
export const dutyOfJob = (job: AdminSyncJob): WorkerDuty | null => DUTY_OF_JOB.get(job) ?? null;

/** A duty's name: its job's, or "Archidekt crawl" for a crawl source's. */
export function dutyLabel(duty: string): string {
  const source = crawlDutySource(duty);
  return source === null ? JOB_LABEL[DUTY_JOB[duty as WorkerDuty]] : `${capital(source)} crawl`;
}
export { crawlDuty };

/** The worker heartbeats every few minutes while a job runs; half an hour without one means its process is gone. */
const STUCK_AFTER_MS = 30 * 60 * 1000;

/** A run that still says running but has stopped heartbeating: its worker died without closing it. */
export const isStuck = (run: AdminSyncRun) => run.status === "running" && Date.now() - Date.parse(run.heartbeatAt) > STUCK_AFTER_MS;

/** Really in flight when it was read (`readAt`, the query's dataUpdatedAt). What the screens poll for. */
export const isLive = (run: AdminSyncRun, readAt: number) =>
  run.status === "running" && readAt - Date.parse(run.heartbeatAt) <= STUCK_AFTER_MS;

/** A run that needs nobody: it did its work, or found nothing new to do. */
export const isFine = (run: AdminSyncRun) => run.status === "succeeded" || run.status === "skipped_unchanged";

export const runState = (run: AdminSyncRun): { tone: Tone; label: string } =>
  isStuck(run) ? { tone: "bad", label: "Stuck" } : { tone: STATUS_TONE[run.status], label: STATUS_LABEL[run.status] };

/** What a job's newest run needs said, as the end of a sentence that starts with its name; null when it needs nothing. */
export function runTrouble(run: AdminSyncRun): string | null {
  if (isStuck(run)) return "is stuck";
  if (run.status === "failed") return "failed";
  if (run.status === "failed_sanity") return "failed its check";
  if (run.status === "abandoned") return "was cut short";
  return null;
}

/** When a duty runs next, in a few words. */
export function nextInWords(next: NextRun, now: number): string {
  const late = lateSince(next, now);
  if (late !== null) return `${elapsed(late)} late`;
  switch (next.kind) {
    case "at":
      return upcoming(next.at);
    case "due":
      return next.since === null ? "Due, never run" : "Due now";
    case "every":
      return `Every ${next.minutes} min`;
    case "onChange":
      return "After each collation";
    case "off":
      return "Not scheduled";
  }
}

/** What each run costs, said before the ask is sent. */
const DUTY_COST: Record<WorkerDuty, string> = {
  collate:
    "Collates new crawled decks into the corpus, then refreshes the commander stats, substitutes, roles, combos and card pairs that changed. Minutes.",
  baseline: "Rebuilds every card's baseline, then re-scores every commander. Several minutes.",
  scores: "Re-scores every commander with the current settings. Several minutes.",
  global_pairs: "Recounts the card pairs over every deck in the corpus. Runs beside the other duties, for a while.",
  edhrec: "Fetches every commander page from EDHREC again, at one request a second. Hours.",
  topdeck:
    "Fetches recent TopDeck.gg tournaments again, paced inside TopDeck's API limit. Runs beside the other duties, for minutes; new decks join the corpus at the next collation.",
};
const CRAWL_COST =
  "Starts a crawl run now, at one request a second, for up to six hours. A deploy to main stops it, and the day's scheduled run counts this one as the day's.";
export const dutyCost = (duty: string): string => (crawlDutySource(duty) === null ? DUTY_COST[duty as WorkerDuty] : CRAWL_COST);
