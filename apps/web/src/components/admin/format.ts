import { ADMIN_ERROR_EVENTS_KEPT } from "@/lib/admin/types";

/** How the console writes times and counts. */

/** Seconds in each step of `ago`, and that step's word: a minute, an hour, a day, a year. */
const AGO_STEPS: readonly [number, string][] = [
  [60, "min"],
  [60, "h"],
  [24, "d"],
  [365, "y"],
];
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const MS_PER_HOUR = 3_600_000;
export const MS_PER_DAY = 24 * MS_PER_HOUR;

/** A length of time in its largest whole unit ("3 h"). */
export function inUnits(ms: number): string {
  let value = Math.max(0, ms / MS_PER_SECOND);
  let unit = "s";
  for (const [size, next] of AGO_STEPS) {
    if (value < size) break;
    value /= size;
    unit = next;
  }
  return `${Math.floor(value)} ${unit}`;
}

/** A daily thing's wait: in hours for its first two days ("42 h"), where "1 d" would read as on time. */
export const dailyWait = (ms: number): string => (ms < 2 * MS_PER_DAY ? `${Math.floor(ms / MS_PER_HOUR)} h` : inUnits(ms));

/** How long since a moment, in its largest whole unit ("3 h"). */
export const elapsed = (iso: string): string => inUnits(Date.now() - Date.parse(iso));

/** How long ago a moment was ("3 h ago"); "never" for none. */
export const ago = (iso: string | null): string => (iso ? `${elapsed(iso)} ago` : "never");

/** "42 s", "3 min 5 s", "1 h 12 min": a run's length at the precision a person reads it. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / MS_PER_SECOND));
  if (seconds < SECONDS_PER_MINUTE) return `${seconds} s`;
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  if (minutes < MINUTES_PER_HOUR) return `${minutes} min ${seconds % SECONDS_PER_MINUTE} s`;
  return `${Math.floor(minutes / MINUTES_PER_HOUR)} h ${minutes % MINUTES_PER_HOUR} min`;
}

const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const TIME_EXACT = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
const DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const DAY_AND_YEAR = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
const UTC_DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

const startOfDay = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** The day in words where a word is shorter: "Today", "Yesterday", "Dec 3", or "Dec 3, 2025" in another year. */
export function day(iso: string): string {
  const at = new Date(iso);
  const days = Math.round((startOfDay(new Date()) - startOfDay(at)) / MS_PER_DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return (at.getFullYear() === new Date().getFullYear() ? DAY : DAY_AND_YEAR).format(at);
}

/** A moment in the admin's own time zone: "Today, 1:29 PM". `exact` adds the seconds, for telling events apart. */
export const when = (iso: string, exact = false): string => `${day(iso)}, ${(exact ? TIME_EXACT : TIME).format(new Date(iso))}`;

/** A moment that is still to come: "7:10 PM" today, "Sat, Dec 26, 3:00 AM" after that. */
export function upcoming(iso: string): string {
  const at = new Date(iso);
  return startOfDay(at) === startOfDay(new Date()) ? TIME.format(at) : `${WEEKDAY.format(at)}, ${TIME.format(at)}`;
}

/** A YYYY-MM-DD UTC day as "Dec 4". */
export const utcDay = (date: string): string => UTC_DAY.format(new Date(`${date}T00:00:00Z`));

/** "since Dec 21" for a figure first recorded after its window's first day; null when the window is whole. UTC dates. */
export const sinceWithin = (since: string | null | undefined, firstDay: string | undefined): string | null =>
  since && firstDay && since > firstDay ? `since ${utcDay(since)}` : null;

export const plural = (count: number, one: string, many = `${one}s`): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;
/** A ticket's count for the last hour: "12", or "25+" once it reaches the events a ticket keeps. */
export const lastHourCount = (count: number): string =>
  count >= ADMIN_ERROR_EVENTS_KEPT ? `${ADMIN_ERROR_EVENTS_KEPT}+` : count.toLocaleString();
export const percent = (share: number): string => `${Math.round(share * 100)}%`;
/** A name in a sentence ("archidekt" becomes "Archidekt"). */
export const capital = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);
