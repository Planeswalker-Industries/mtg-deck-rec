/**
 * The site alert: one line under the site header for every visitor, set and cleared from the admin home. Stored as the
 * public `site_alert` row of app_config (supabase/migrations/20261216000300_site_alert.sql).
 */

export const SITE_ALERT_LEVELS = ["ok", "warning", "error"] as const;
export type SiteAlertLevel = (typeof SITE_ALERT_LEVELS)[number];

export interface SiteAlert {
  level: SiteAlertLevel;
  text: string;
  /** When it was set (ISO). */
  setAt: string;
}

/** What the admin's dropdown offers for each level, as the owner asked for it. */
export const SITE_ALERT_CHOICE: Record<SiteAlertLevel, string> = {
  ok: "✅ Good news",
  warning: "⚠️ Warning",
  error: "❌ Problem",
};

/** The word beside the icon on the bar: a status colour always comes with a label. */
export const SITE_ALERT_LABEL: Record<SiteAlertLevel, string> = {
  ok: "News",
  warning: "Heads up",
  error: "Problem",
};

const isLevel = (value: unknown): value is SiteAlertLevel => SITE_ALERT_LEVELS.includes(value as SiteAlertLevel);

/** The stored value as an alert, or null when there is none (cleared, never set, or not a shape we know). */
export function parseSiteAlert(value: unknown): SiteAlert | null {
  if (typeof value !== "object" || value === null) return null;
  const { level, text, setAt } = value as Record<string, unknown>;
  if (!isLevel(level) || typeof text !== "string" || text.trim() === "" || typeof setAt !== "string") return null;
  return { level, text: text.trim(), setAt };
}
