import { SITE_NAME } from "@/lib/constants";
import { SITE_URL } from "@/lib/site";
import { emailConfigured, sendEmail } from "./email";
import { logError } from "./error-log";
import { createAdminClient } from "./supabase-admin";

/**
 * Alerts for platform admins, by email: a job failed or stuck, a crawl source switched itself off, the worker went
 * quiet, a new kind of error, a new feedback report; and once a day a digest of the site's last 24 hours.
 *
 * The worker asks for a dispatch on every pass (`/api/internal/admin-alerts`) and a daily cron asks as a fallback
 * (`/api/cron/admin-alerts`), so a dead worker is noticed too. The database decides what is new
 * (`admin_alerts_collect` records each alert as it returns it), so two callers at once never send the same alert twice.
 * Settings live in `app_config.admin_alerts` (on or off, the digest's hour, how long counts as stuck or silent).
 */

/** Each alert kind's group heading in the email, and where in the admin area it is looked at. */
const KIND: Record<string, { heading: string; path: string }> = {
  sync_run: { heading: "Worker jobs that failed", path: "/admin/sync-runs" },
  sync_stuck: { heading: "Worker jobs that are stuck", path: "/admin/sync-runs" },
  worker_silent: { heading: "Worker gone quiet", path: "/admin" },
  crawl_disabled: { heading: "Crawl sources switched off", path: "/admin/crawls" },
  error_ticket: { heading: "New errors", path: "/admin/errors" },
  feedback_report: { heading: "New feedback reports", path: "/admin/reports" },
};
const KIND_ORDER = Object.keys(KIND);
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

export function digestEmail(digest: Digest): { subject: string; text: string } {
  const worker = digest.workerLastSeen ? `last checked in ${WHEN.format(new Date(digest.workerLastSeen))} UTC` : "has never checked in";
  const text = [
    "The last 24 hours:",
    `- ${count(digest.newUsers, "new account")}, ${count(digest.newDecks, "deck")} saved, ${count(digest.journeys, "journey")} started`,
    `- Worker: ${count(digest.succeededRuns, "run")} succeeded, ${digest.failedRuns.toLocaleString()} failed; it ${worker}`,
    "",
    "Open now:",
    `- ${count(digest.openReports, "feedback report")}: ${SITE_URL}/admin/reports`,
    `- ${count(digest.openErrors, "error ticket")} (${count(digest.openWarnings, "warning")}): ${SITE_URL}/admin/errors`,
    ...(digest.disabledSources.length > 0 ? [`- Crawl sources switched off: ${digest.disabledSources.join(", ")}`] : []),
    "",
    `${SITE_URL}/admin`,
  ].join("\n");
  const needs = digest.openReports + digest.openErrors + digest.failedRuns;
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
  if (alerts.length > 0) await sendToAll(to, alertsEmail(alerts));

  const claim = await db.rpc("admin_alerts_claim_digest");
  if (claim.error) throw new Error(`Claiming the digest failed: ${claim.error.message}`);
  if (claim.data === true) {
    const digest = await db.rpc("admin_alerts_digest");
    if (digest.error) throw new Error(`Reading the digest failed: ${digest.error.message}`);
    await sendToAll(to, digestEmail(digest.data as unknown as Digest));
  }

  return { alerts: alerts.length, digest: claim.data === true, recipients: to.length };
}
