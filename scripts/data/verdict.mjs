/**
 * How a measured figure stands against its limit. Shared by check-budgets.mjs and the daily admin email, so both say the
 * same of the same figure.
 *
 * @typedef {object} Limit a limit of docs/data/budgets.json
 * @property {string} id
 * @property {number} max
 * @property {string | null} after the finding whose fix makes the limit reachable
 * @property {string} [idle] what it means when there was nothing to measure, for a limit where that is normal
 */

/** The findings still open, by id. @param {readonly { id: string; status: string }[]} findings */
export const openFindings = (findings) => new Set(findings.filter((finding) => finding.status !== "done").map((finding) => finding.id));

/**
 * `ok`, `not judged` (nothing to measure, and that is normal), `known` (over, or missing, while its finding is open),
 * `breach`, or `missing`.
 *
 * @param {Limit} limit
 * @param {number | null} value
 * @param {ReadonlySet<string>} open
 * @returns {{ verdict: "ok" | "not judged" | "known" | "breach" | "missing"; reason?: string }}
 */
export function verdictOf(limit, value, open) {
  if (value === null && limit.idle) return { verdict: "not judged", reason: limit.idle };
  if (value !== null && Number(value) <= limit.max) return { verdict: "ok" };
  if (limit.after !== null && open.has(limit.after)) return { verdict: "known", reason: limit.after };
  return { verdict: value === null ? "missing" : "breach" };
}
