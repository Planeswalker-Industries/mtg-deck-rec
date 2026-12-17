import { scoringConfigSchema } from "@mtg/core/scoring";
import { z } from "zod";

/**
 * The settings the admin Settings screen edits (`admin_set_config`), each a part of `app_config`, with the schema a new
 * value must pass. Shared by the editor, which checks as you type, and the route, which checks again before the call.
 * The editor changes values only: an edit keeps every key and each value's type (`sameShape`), so a typo can't add a
 * setting nobody reads or drop one the code needs. The schemas aren't strict for the same reason: a key a schema
 * doesn't name is kept as it is, not refused.
 */

const HOURS_PER_DAY = 24;
const MINUTES_PER_HOUR = 60;
const LAST_HOUR_UTC = HOURS_PER_DAY - 1;
/** A day in seconds, the longest rate-limit window: budgets are per minute or per hour today. */
const MAX_WINDOW_SECONDS = 86_400;
/** A month in hours: the alert lookback and the slowest worker cadence worth naming in hours. */
const MAX_HOURS = 720;
/** A year in days: no duty waits longer between runs. */
const MAX_DAYS = 365;
/** A Commander deck is 100 cards: the serving functions must take at least a whole deck. */
const COMMANDER_DECK_CARDS = 100;
/**
 * The most cards an anonymous caller may send to the serving functions. These clamps protect the database from large
 * reads, so a value far past today's (250 and 400) defeats them.
 */
const MAX_SERVING_CARDS = 2000;
/** Requests per window: far above any budget a visitor needs. */
const MAX_RATE_LIMIT = 100_000;

const int = (min: number, max: number) => z.int().min(min).max(max);
const hourUtc = int(0, LAST_HOUR_UTC);
const days = int(1, MAX_DAYS);

const workerSchema = z
  .object({
    pollSeconds: int(1, MAX_WINDOW_SECONDS),
    crawlHourUtc: hourUtc,
    crawlSources: z
      .array(z.string().regex(/^[a-z]+$/, "A source is its lower-case name, like archidekt."))
      .refine((list) => new Set(list).size === list.length, "Name each source once."),
    collateEveryMinutes: int(1, MAX_HOURS * MINUTES_PER_HOUR),
    baselineHourUtc: hourUtc,
    easeHourUtc: hourUtc,
    edhrecEveryDays: days,
    topdeckEveryDays: days,
    globalPairsEveryDays: days,
    retryHours: int(1, MAX_HOURS),
    crawlResumeMinutes: int(1, HOURS_PER_DAY * MINUTES_PER_HOUR),
    crawlResumesPerDay: int(0, HOURS_PER_DAY),
    substitutesRebuildDays: days,
  })
  .partial();

const rateLimitsSchema = z.record(
  z.string().regex(/^[a-z_]+$/),
  z.object({ limit: int(1, MAX_RATE_LIMIT), windowSeconds: int(1, MAX_WINDOW_SECONDS) }),
);

const servingLimitsSchema = z.object({ deckCards: int(COMMANDER_DECK_CARDS, MAX_SERVING_CARDS), poolCards: int(1, MAX_SERVING_CARDS) });

const adminAlertsSchema = z
  .object({
    enabled: z.boolean(),
    digestHourUtc: hourUtc,
    lookbackHours: int(1, MAX_HOURS),
    stuckAfterMinutes: int(1, MAX_HOURS * MINUTES_PER_HOUR),
    workerSilentMinutes: int(1, MAX_HOURS * MINUTES_PER_HOUR),
  })
  .partial();

export const ADMIN_SETTINGS = {
  worker: {
    label: "Worker schedule",
    about: "When the worker runs each duty. It reads these on every pass.",
    schema: workerSchema,
  },
  "scoring.weights": {
    label: "Scoring weights",
    about:
      "Each list's weight per score component, from 0 to 1; a blend renormalises over the components a card has data for. Requests pick a change up within a minute.",
    schema: scoringConfigSchema.shape.weights,
  },
  rate_limits: {
    label: "Rate limits",
    about: "Each budget: how many requests a visitor may make per window, in seconds. Servers pick a change up within a minute.",
    schema: rateLimitsSchema,
  },
  serving_limits: {
    label: "Serving limits",
    about: "The most cards an anonymous caller may send in a deck, and in a pool of candidates.",
    schema: servingLimitsSchema,
  },
  admin_alerts: {
    label: "Admin alerts",
    about: "Email alerts to platform admins, and the daily digest's hour (UTC).",
    schema: adminAlertsSchema,
  },
} as const satisfies Record<string, { label: string; about: string; schema: z.ZodType }>;

export type AdminSettingKey = keyof typeof ADMIN_SETTINGS;
export const ADMIN_SETTING_KEYS = Object.keys(ADMIN_SETTINGS) as AdminSettingKey[];

/** Plain explanations of the fields whose names don't say enough, by setting and path. */
export const ADMIN_SETTING_HINTS: Partial<Record<AdminSettingKey, Record<string, string>>> = {
  worker: {
    pollSeconds: "Seconds between passes while there is nothing to do.",
    crawlHourUtc: "The hour (UTC) the daily deck crawl starts.",
    crawlSources: "The sources the daily crawl runs, comma-separated.",
    collateEveryMinutes: "Minutes between collations of the raw decks into the corpus.",
    baselineHourUtc: "The hour (UTC) the colour baselines are rebuilt.",
    easeHourUtc: "The hour (UTC) a due EASE refit may start.",
    retryHours: "Hours before a failed duty is tried again.",
    crawlResumeMinutes: "After a failed crawl run, minutes before another starts with what is left of the day.",
    crawlResumesPerDay: "The most times a failed crawl run is followed by another in a day.",
    substitutesRebuildDays: "Days before every substitute list is rebuilt anyway.",
  },
  admin_alerts: {
    enabled: "Send alert emails and the digest at all.",
    lookbackHours:
      "How far back the alerts look for something new. Keep it above 24: a worker that is down is only noticed by the daily check.",
    stuckAfterMinutes: "A running sync run counts as stuck after this many minutes without a heartbeat, however long it has run.",
    workerSilentMinutes: "The worker counts as silent after this long without a heartbeat.",
  },
};

/** A stored JSON value. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** One editable setting as the server returns it. */
export interface AdminSetting {
  key: AdminSettingKey;
  value: { [key: string]: Json };
  updatedAt: string;
}

export const isPlainObject = (v: unknown): v is { [key: string]: Json } => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Whether `next` has the same keys as `current` at every level, and the same kind of value at each (a list stays a
 * list of the same kind, a null may become a number and back), so an edit changes values and nothing else.
 */
export function sameShape(current: Json, next: Json): boolean {
  if (isPlainObject(current)) {
    if (!isPlainObject(next)) return false;
    const a = Object.keys(current);
    const b = Object.keys(next);
    return a.length === b.length && a.every((k) => k in next && sameShape(current[k]!, next[k]!));
  }
  if (Array.isArray(current)) return Array.isArray(next);
  if (current === null || next === null) return current === null ? next === null || typeof next === "number" : typeof current === "number";
  return typeof current === typeof next;
}

/** One changed value: where it sits, and what it was and becomes. */
export interface SettingChange {
  path: string[];
  from: Json;
  to: Json;
}

/** Every leaf whose value differs between the two, in the stored order. */
export function settingChanges(current: Json, next: Json, path: string[] = []): SettingChange[] {
  if (isPlainObject(current) && isPlainObject(next)) {
    return Object.keys(current).flatMap((k) => settingChanges(current[k]!, next[k] ?? null, [...path, k]));
  }
  return JSON.stringify(current) === JSON.stringify(next) ? [] : [{ path, from: current, to: next }];
}

/**
 * Checks a new value for a setting against its schema and the stored value's shape. Returns the problems as
 * `path: message` lines, or none.
 */
export function settingProblems(key: AdminSettingKey, current: Json, next: Json): string[] {
  if (!sameShape(current, next)) return ["An edit changes values only: every key stays, and each keeps its kind of value."];
  const parsed = ADMIN_SETTINGS[key].schema.safeParse(next);
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => (issue.path.length > 0 ? `${issue.path.join(" › ")}: ${issue.message}` : issue.message));
}
