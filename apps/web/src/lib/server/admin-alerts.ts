import budgets from "../../../../../docs/data/budgets.json";
import { findings } from "../../../../../docs/data/findings.json";
import { openFindings, verdictOf, type Limit } from "../../../../../scripts/data/verdict.mjs";
import { SITE_NAME } from "@/lib/constants";
import { SITE_URL } from "@/lib/site";
import { emailConfigured, sendEmail } from "./email";
import { logError } from "./error-log";
import { createAdminClient } from "./supabase-admin";

/**
 * Alerts for platform admins, by email: a job failed or stuck, a crawl source switched itself off, the worker went
 * quiet, a daily crawl or the daily card sync that didn't run, an open error that surges, a new kind of error, a new
 * feedback report; and once a day a digest of the site's last 24 hours.
 *
 * The worker asks for a dispatch on every pass (`/api/internal/admin-alerts`) and a daily cron asks as a fallback
 * (`/api/cron/admin-alerts`), so a dead worker is noticed too. The database decides what is new
 * (`admin_alerts_collect` records each alert as it returns it), so two callers at once never send the same alert twice.
 * An email that reached no admin hands its alerts back (`admin_alerts_release`), so the next pass tries them again.
 * Settings live in `app_config.admin_alerts` (on or off, the digest's hour, how long counts as stuck or silent, how
 * many errors an hour are a surge).
 */

/** Each alert kind's group heading in the email, and where in the admin area it is looked at. */
const KIND: Record<string, { heading: string; path: string }> = {
  sync_run: { heading: "Worker jobs that failed", path: "/admin/sync-runs" },
  sync_stuck: { heading: "Worker jobs that are stuck", path: "/admin/sync-runs" },
  worker_silent: { heading: "Worker gone quiet", path: "/admin" },
  sync_late: { heading: "Daily card sync missed", path: "/admin/sync-runs" },
  crawl_late: { heading: "Crawls that didn't start", path: "/admin" },
  crawl_disabled: { heading: "Crawl sources switched off", path: "/admin/crawls" },
  error_surge: { heading: "Errors surging", path: "/admin/errors" },
  error_ticket: { heading: "New errors", path: "/admin/errors" },
  feedback_report: { heading: "New feedback reports", path: "/admin/reports" },
};
const KIND_ORDER = Object.keys(KIND);
/** The digest's `admin_alerts_sent` kind; its ref is the UTC date it was claimed for. */
const DIGEST_KIND = "digest";
/** A long error or report is cut in the email; the admin area has the whole thing. */
const MAX_DETAIL_CHARS = 300;

interface Alert {
  kind: string;
  ref: string;
  title: string;
  detail: Record<string, unknown>;
  happened_at: string;
}

interface Digest {
  newUsers: number;
  newDecks: number;
  journeys: number;
  openReports: number;
  openErrors: number;
  openWarnings: number;
  failedRuns: number;
  succeededRuns: number;
  workerLastSeen: string | null;
  disabledSources: string[];
  /** What the database's limits measure, by limit id (docs/data/budgets.json); absent before its migration. */
  limits?: Record<string, number | null>;
}

export interface DispatchResult {
  alerts: number;
  digest: boolean;
  recipients: number;
  skipped?: string;
}

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const WHEN = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function detailLine(alert: Alert): string | null {
  const text = alert.detail.error ?? alert.detail.message ?? alert.detail.reason;
  if (typeof text !== "string" || text === "") return null;
  return text.length > MAX_DETAIL_CHARS ? `${text.slice(0, MAX_DETAIL_CHARS)}…` : text;
}

/** One email for every new alert, grouped by kind, each group with the link to the screen that deals with it. */
export function alertsEmail(alerts: Alert[]): { subject: string; text: string } {
  const kinds = [...new Set(alerts.map((a) => a.kind))].sort((a, b) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b));
  const lines: string[] = [];
  for (const kind of kinds) {
    const group = alerts.filter((a) => a.kind === kind);
    const meta = KIND[kind] ?? { heading: kind, path: "/admin" };
    lines.push(`${meta.heading} (${group.length})`, `${SITE_URL}${meta.path}`, "");
    for (const alert of group) {
      lines.push(`- ${alert.title} · ${WHEN.format(new Date(alert.happened_at))} UTC`);
      const detail = detailLine(alert);
      if (detail) lines.push(`  ${detail.replace(/\s+/g, " ")}`);
    }
    lines.push("");
  }
  lines.push("Alerts are set in app_config.admin_alerts.");
  const headline = kinds.map((k) => (KIND[k]?.heading ?? k).toLowerCase()).join(", ");
  return { subject: `${SITE_NAME} admin: ${count(alerts.length, "alert")} (${headline})`, text: lines.join("\n") };
}

/**
 * The database's limits as check-budgets.mjs judges them: a line for each that needs a look (over, or unreadable, or a check
 * that broke would read as fine), and one for each that says nothing new: nothing to measure, or its fix is still open.
 */
export function judgeLimits(measured: Record<string, number | null>): { broken: string[]; noted: string[] } {
  const open = openFindings(findings);
  const broken: string[] = [];
  const noted: string[] = [];
  for (const [id, value] of Object.entries(measured)) {
    const limit = (budgets.limits as Limit[]).find((l) => l.id === id);
    if (!limit) {
      broken.push(`${id}: no such limit in docs/data/budgets.json`);
      continue;
    }
    const { verdict, reason } = verdictOf(limit, value, open);
    if (verdict === "breach") broken.push(`${id}: ${value?.toLocaleString()}, limit ${limit.max.toLocaleString()}`);
    else if (verdict === "missing") broken.push(`${id}: couldn't be read`);
    else if (verdict !== "ok") noted.push(`${id}: ${verdict} (${reason})`);
  }
  return { broken, noted };
}

export function digestEmail(digest: Digest): { subject: string; text: string } {
  const worker = digest.workerLastSeen ? `last checked in ${WHEN.format(new Date(digest.workerLastSeen))} UTC` : "has never checked in";
  const { broken, noted } = judgeLimits(digest.limits ?? {});
  const text = [
    "The last 24 hours:",
    `- ${count(digest.newUsers, "new account")}, ${count(digest.newDecks, "deck")} saved, ${count(digest.journeys, "journey")} started`,
    `- Worker: ${count(digest.succeededRuns, "run")} succeeded, ${digest.failedRuns.toLocaleString()} failed; it ${worker}`,
    "",
    "Open now:",
    `- ${count(digest.openReports, "feedback report")}: ${SITE_URL}/admin/reports`,
    `- ${count(digest.openErrors, "error ticket")} (${count(digest.openWarnings, "warning")}): ${SITE_URL}/admin/errors`,
    ...(digest.disabledSources.length > 0 ? [`- Crawl sources switched off: ${digest.disabledSources.join(", ")}`] : []),
    ...(broken.length > 0 ? ["", "Database limits broken:", ...broken.map((line) => `- ${line}`)] : []),
    ...(noted.length > 0 ? ["", "Database limits with nothing to do:", ...noted.map((line) => `- ${line}`)] : []),
    "",
    `${SITE_URL}/admin`,
  ].join("\n");
  const needs = digest.openReports + digest.openErrors + digest.failedRuns + broken.length;
  return { subject: `${SITE_NAME} daily: ${needs === 0 ? "all quiet" : `${needs} to look at`}`, text };
}

async function sendToAll(recipients: string[], email: { subject: string; text: string }): Promise<number> {
  let sent = 0;
  for (const to of recipients) {
    const result = await sendEmail({ to, ...email });
    if (result.ok) sent += 1;
    else
      logError({ area: "adminAlerts.send", error: new Error(result.failure), code: "EMAIL_FAILED", context: { subject: email.subject } });
  }
  return sent;
}

/**
 * Marks alerts as unsent again after their email reached nobody, so the next pass collects them again. A failure here
 * only costs those alerts (as before the release existed), so it is logged rather than thrown.
 */
async function release(db: ReturnType<typeof createAdminClient>, items: { kind: string; ref: string }[]): Promise<void> {
  const { error } = await db.rpc("admin_alerts_release", { p_kinds: items.map((i) => i.kind), p_refs: items.map((i) => i.ref) });
  if (error)
    logError({ area: "adminAlerts.release", error: new Error(error.message), code: error.code, context: { alerts: items.length } });
}

/** Collects what is new, emails it to every platform admin, and sends the day's digest when it is due. */
export async function dispatchAdminAlerts(): Promise<DispatchResult> {
  if (!emailConfigured()) return { alerts: 0, digest: false, recipients: 0, skipped: "email isn't set up" };
  const db = createAdminClient();

  const recipients = await db.rpc("admin_alerts_recipients");
  if (recipients.error) throw new Error(`Reading the alert recipients failed: ${recipients.error.message}`);
  const to = recipients.data ?? [];
  // With nobody to tell, nothing is collected, so alerts stay new until there is.
  if (to.length === 0) return { alerts: 0, digest: false, recipients: 0, skipped: "no platform admin has a confirmed address" };

  const collected = await db.rpc("admin_alerts_collect");
  if (collected.error) throw new Error(`Collecting alerts failed: ${collected.error.message}`);
  const alerts = (collected.data ?? []) as unknown as Alert[];
  let alertsSent = alerts.length;
  if (alerts.length > 0 && (await sendToAll(to, alertsEmail(alerts))) === 0) {
    await release(db, alerts);
    alertsSent = 0;
  }

  const claim = await db.rpc("admin_alerts_claim_digest");
  if (claim.error) throw new Error(`Claiming the digest failed: ${claim.error.message}`);
  let digestSent = false;
  if (claim.data === true) {
    // The claim's ref, as admin_alerts_claim_digest writes it: today's date in UTC.
    const claimed = { kind: DIGEST_KIND, ref: new Date().toISOString().slice(0, "YYYY-MM-DD".length) };
    const digest = await db.rpc("admin_alerts_digest");
    if (digest.error) {
      await release(db, [claimed]);
      throw new Error(`Reading the digest failed: ${digest.error.message}`);
    }
    digestSent = (await sendToAll(to, digestEmail(digest.data as unknown as Digest))) > 0;
    if (!digestSent) await release(db, [claimed]);
  }

  return { alerts: alertsSent, digest: digestSent, recipients: to.length };
}
