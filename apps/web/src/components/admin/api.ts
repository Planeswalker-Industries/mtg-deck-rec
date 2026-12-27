"use client";

import type { SwitchableSource } from "@mtg/core/worker";
import {
  ADMIN_AUDIT_PAGE,
  ADMIN_DECK_PAGE,
  type AdminCollectionSort,
  type AdminCrawlRun,
  type AdminDeckSort,
  type AdminDeckVisibility,
  type AdminSyncJob,
  type AdminSyncStatus,
  type AdminUserSort,
  type AdminAcceptRate,
  type AdminAuditPage,
  type AdminCollectionItemPage,
  type AdminCrawlSource,
  type AdminCrawledDeckCard,
  type AdminCrawledDeckPage,
  type AdminErrorEvent,
  type AdminErrorTicketPage,
  type AdminFeedbackReply,
  type AdminFeedbackReportPage,
  type AdminDeckCard,
  type AdminSiteStats,
  type AdminWorkerSchedule,
  type AdminTopdeckOverview,
  type AdminSyncRun,
  type AdminSyncRunPage,
  type AdminTag,
  type AdminTagPage,
  type AdminTagSort,
  type AdminUser,
  type AdminUserCollection,
  type AdminUserDeck,
  type AdminDeckPage,
  type AdminRecMode,
  type AdminTrends,
  type AdminBuilderWeek,
  type AdminStepCounts,
  type AdminBuyCounts,
  type AdminErrorMuted,
  type AdminErrorOrigins,
  type AdminErrorSort,
  type AdminErrorTriage,
  type AdminReportErrorTicket,
  type AdminBuildExplainer,
  type AdminTicketBoard,
  type AdminServiceHealth,
  type AdminUserPage,
  type AdminGameChangerList,
} from "@/lib/admin/types";
import type { SetAdminGameChangerInput, SetAdminSiteAlertInput, UpdateAdminSettingInput } from "@/lib/admin/schemas";
import type { AdminSetting } from "@/lib/admin/settings";
import type { SiteAlert } from "@/lib/site-alert";

/**
 * The admin area's calls to our own /api/admin routes, never to Supabase directly: the accounts list joins `auth.users`,
 * which no API role can read, and every admin write is a security-definer function with guards rather than a table
 * update. Routing through the app keeps all of that server-side, keeps the session in the http-only cookies the rest of
 * the site uses, and means the admin bundle carries no Supabase credentials or query building at all.
 */

const USERS = "/api/admin/users";
const TAGS = "/api/admin/tags";
const SYNC_RUNS = "/api/admin/sync-runs";
const ACCEPT_RATES = "/api/admin/accept-rates";
const DECKS = "/api/admin/decks";
const SETTINGS = "/api/admin/settings";
const GAME_CHANGERS = "/api/admin/game-changers";
const SITE_ALERT = "/api/admin/site-alert";
const REVALIDATE = "/api/admin/revalidate";
const HOME = "/api/admin/home";
const CRAWLS = "/api/admin/crawls";
const WORKER = "/api/admin/worker";
const TOPDECK = "/api/admin/topdeck";
const SOURCES = "/api/admin/sources";
const REPORTS = "/api/admin/reports";
const ERRORS = "/api/admin/errors";

/** Rows per "More" on the reports, error tickets and crawled decks screens. */
export const INBOX_PAGE = 25;

interface Failure {
  ok: false;
  error: { code: string; message: string; fieldErrors?: Record<string, string> };
}
type Envelope<T> = { ok: true; data: T } | Failure;

const UNAUTHENTICATED = 401;

/** A refused or failed admin call, with the message the server wrote for the admin. */
export class AdminApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "AdminApiError";
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
    // The session is an http-only cookie; nothing here carries a token of its own.
    credentials: "same-origin",
  });

  let body: Envelope<T> | null = null;
  try {
    body = (await response.json()) as Envelope<T>;
  } catch {
    // An empty or non-JSON body (a proxy error page) falls through to the status below.
  }

  if (!response.ok || !body || body.ok !== true) {
    // A session that ended while the tab was open: sign in and come back, rather than leave every list failing.
    if (response.status === UNAUTHENTICATED) {
      // A whole page load: the server decides afresh who may come back in.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(`/sign-in?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    }
    const error = body && body.ok === false ? body.error : undefined;
    throw new AdminApiError(error?.message ?? `Request failed (${response.status}).`, response.status);
  }
  return body.data;
}

const recordUrl = (base: string, id: string | number) => `${base}/${encodeURIComponent(String(id))}`;
const order = (ascending: boolean) => (ascending ? "ASC" : "DESC");

/** Which accounts the Accounts screen lists. */
export type AccountScope = "all" | "admins" | "banned";

export interface AccountList {
  search: string;
  scope: AccountScope;
  sort: AdminUserSort;
  ascending: boolean;
  offset: number;
  limit: number;
}

export interface AdminDeckList {
  search: string;
  visibility: AdminDeckVisibility;
  sort: AdminDeckSort;
  ascending: boolean;
  offset: number;
}

export interface TagList {
  search: string;
  disabledOnly: boolean;
  functionalOnly: boolean;
  sort: AdminTagSort;
  ascending: boolean;
  offset: number;
  limit: number;
}

export interface SyncRunList {
  job: AdminSyncJob | null;
  status: AdminSyncStatus | null;
  offset: number;
  limit: number;
}

/** The error list's filters, as the screen holds them. */
export interface AdminErrorFilter {
  openOnly: boolean;
  level: "error" | "warning" | null;
  source: "server" | "client" | null;
  area: string | null;
  muted: AdminErrorMuted;
  origin: AdminErrorOrigins;
  sort: AdminErrorSort;
}

export const adminApi = {
  getUsers: (list: AccountList) => {
    const query = new URLSearchParams({
      sort: list.sort,
      order: order(list.ascending),
      offset: String(list.offset),
      limit: String(list.limit),
    });
    if (list.search) query.set("q", list.search);
    if (list.scope === "admins") query.set("adminsOnly", "1");
    if (list.scope === "banned") query.set("bannedOnly", "1");
    return call<AdminUserPage>(`${USERS}?${query}`);
  },
  getUser: (id: string) => call<AdminUser>(recordUrl(USERS, id)),
  updateUser: (id: string, next: AdminUserEdit, previous: AdminUserEdit) =>
    call<AdminUser>(recordUrl(USERS, id), { method: "PATCH", body: JSON.stringify(changedUserFields(next, previous)) }),

  getTags: (list: TagList) => {
    const query = new URLSearchParams({
      sort: list.sort,
      order: order(list.ascending),
      offset: String(list.offset),
      limit: String(list.limit),
    });
    if (list.search) query.set("q", list.search);
    if (list.disabledOnly) query.set("disabledOnly", "1");
    if (list.functionalOnly) query.set("functionalOnly", "1");
    return call<AdminTagPage>(`${TAGS}?${query}`);
  },
  getTag: (id: string) => call<AdminTag>(recordUrl(TAGS, id)),
  // The switch travels every time; the reason only matters while the tag is off, and the database drops it otherwise.
  updateTag: (id: string, disabled: boolean, reason: string) =>
    call<AdminTag>(recordUrl(TAGS, id), {
      method: "PATCH",
      body: JSON.stringify({ disabled, disabledReason: disabled ? emptyToNull(reason) : null }),
    }),

  getSyncRuns: (list: SyncRunList) => {
    const query = new URLSearchParams({ order: "DESC", offset: String(list.offset), limit: String(list.limit) });
    if (list.job) query.set("job", list.job);
    if (list.status) query.set("status", list.status);
    return call<AdminSyncRunPage>(`${SYNC_RUNS}?${query}`);
  },
  getSyncRun: (id: number) => call<AdminSyncRun>(recordUrl(SYNC_RUNS, id)),
  getAcceptRates: (days: number, mode: AdminRecMode | null) => {
    const query = new URLSearchParams({ days: String(days) });
    if (mode) query.set("mode", mode);
    return call<AdminAcceptRate[]>(`${ACCEPT_RATES}?${query}`);
  },

  // Reads of players' private data: each call writes an audit row in the database, so a screen asks once, when what it
  // shows is opened.
  getUserDecks: (userId: string) => call<AdminUserDeck[]>(`${recordUrl(USERS, userId)}/decks`),
  getDeckCards: (deckId: string) => call<AdminDeckCard[]>(`${recordUrl(DECKS, deckId)}/cards`),
  getUserCollection: (userId: string) => call<AdminUserCollection>(`${recordUrl(USERS, userId)}/collection`),
  getUserCollectionItems: (userId: string, list: { search: string; sort: AdminCollectionSort; ascending: boolean; offset: number }) =>
    call<AdminCollectionItemPage>(
      `${recordUrl(USERS, userId)}/collection/items?${new URLSearchParams({
        search: list.search,
        sort: list.sort,
        order: order(list.ascending),
        offset: String(list.offset),
      })}`,
    ),
  /** Deletes an account for good, from its page's danger section; `confirm` is its email as typed (its id when it has none). */
  deleteUser: (id: string, confirm: string) =>
    call<AdminUser>(recordUrl(USERS, id), { method: "DELETE", body: JSON.stringify({ confirm }) }),

  // The overview: counts and status, no player's data, so no audit row and free to refresh; and its switches: Run now,
  // whether TopDeck counts, and a source that refused us back on.
  getSiteStats: () => call<AdminSiteStats>(HOME),
  getOpenCounts: () => call<{ reports: number; errors: number }>("/api/admin/open-counts"),
  getCrawlSources: async () => (await call<{ sources: AdminCrawlSource[] }>(`${CRAWLS}/sources`)).sources,
  getCrawlRuns: (days: number) => call<AdminCrawlRun[]>(`${CRAWLS}/runs?days=${days}`),
  getWorkerSchedule: () => call<AdminWorkerSchedule>(WORKER),
  getLatestSyncRuns: () => call<AdminSyncRun[]>(`${SYNC_RUNS}/latest`),
  requestWorkerRun: (duty: string) =>
    call<{ duty: string; requestedAt: string }>(`${WORKER}/run`, { method: "POST", body: JSON.stringify({ duty }) }),
  getTopdeckOverview: () => call<AdminTopdeckOverview>(TOPDECK),
  setTopdeckCounted: (counted: boolean) => call<AdminTopdeckOverview>(TOPDECK, { method: "POST", body: JSON.stringify({ counted }) }),

  enableSource: (source: SwitchableSource) =>
    call<{ changed: boolean }>(`${SOURCES}/enable`, { method: "POST", body: JSON.stringify({ source }) }),

  // The inboxes and the crawl corpus, paged by "More". A report also reads the error tickets around it.
  getReports: (openOnly: boolean, offset: number) =>
    call<AdminFeedbackReportPage>(
      `${REPORTS}?${new URLSearchParams({ open: openOnly ? "1" : "0", offset: String(offset), limit: String(INBOX_PAGE) })}`,
    ),
  setReportResolved: (id: number, resolved: boolean) =>
    call<null>(`${REPORTS}/${id}`, { method: "PATCH", body: JSON.stringify({ resolved }) }),
  replyToReport: (id: number, message: string, resolve: boolean) =>
    call<AdminFeedbackReply>(`${REPORTS}/${id}/replies`, { method: "POST", body: JSON.stringify({ message, resolve }) }),
  getReportErrors: (id: number) => call<AdminReportErrorTicket[]>(`${REPORTS}/${id}/errors`),
  getErrorTickets: (filter: AdminErrorFilter, offset: number) => {
    const query = new URLSearchParams({ open: filter.openOnly ? "1" : "0", offset: String(offset), limit: String(INBOX_PAGE) });
    if (filter.level) query.set("level", filter.level);
    if (filter.source) query.set("source", filter.source);
    if (filter.area) query.set("area", filter.area);
    if (filter.muted !== "hide") query.set("muted", filter.muted);
    if (filter.origin !== "visitor") query.set("origin", filter.origin);
    if (filter.sort !== "last_seen") query.set("sort", filter.sort);
    return call<AdminErrorTicketPage>(`${ERRORS}?${query}`);
  },
  resolveErrors: (ids: number[]) => call<{ resolved: number }>(`${ERRORS}/resolve`, { method: "POST", body: JSON.stringify({ ids }) }),
  getErrorTriage: () => call<AdminErrorTriage>(`${ERRORS}/mutes`),
  muteErrors: (area: string, code: string | null) =>
    call<AdminErrorTriage>(`${ERRORS}/mutes`, { method: "POST", body: JSON.stringify(code ? { area, code } : { area }) }),
  unmuteErrors: (id: number) => call<AdminErrorTriage>(`${ERRORS}/mutes?id=${id}`, { method: "DELETE" }),
  getErrorEvents: (id: number) => call<AdminErrorEvent[]>(`${ERRORS}/${id}`),
  setErrorResolved: (id: number, resolved: boolean) =>
    call<null>(`${ERRORS}/${id}`, { method: "PATCH", body: JSON.stringify({ resolved }) }),
  getCrawledDecks: (source: string | null, search: string, offset: number) => {
    const query = new URLSearchParams({ offset: String(offset), limit: String(INBOX_PAGE) });
    if (source) query.set("source", source);
    if (search) query.set("search", search);
    return call<AdminCrawledDeckPage>(`${CRAWLS}?${query}`);
  },
  getCrawledDeckCards: (deckId: number) => call<AdminCrawledDeckCard[]>(`${CRAWLS}/decks?deckId=${deckId}`),

  // The audit log, decks, trends, health, settings and the page cache.
  getAuditLog: (filter: { action: string | null; userId: string | null }, before: number | null) => {
    const query = new URLSearchParams({ limit: String(ADMIN_AUDIT_PAGE) });
    if (filter.action) query.set("action", filter.action);
    if (filter.userId) query.set("userId", filter.userId);
    if (before !== null) query.set("before", String(before));
    return call<AdminAuditPage>(`/api/admin/audit-log?${query}`);
  },
  /** Players' decks. Any visibility but `public` is an audited look. */
  getDecks: (list: AdminDeckList) => {
    const query = new URLSearchParams({
      visibility: list.visibility,
      sort: list.sort,
      order: order(list.ascending),
      offset: String(list.offset),
      limit: String(ADMIN_DECK_PAGE),
    });
    if (list.search) query.set("search", list.search);
    return call<AdminDeckPage>(`${DECKS}?${query}`);
  },
  hideDeck: (deckId: string) =>
    call<{ id: string; isPublic: boolean }>(recordUrl(DECKS, deckId), { method: "PATCH", body: JSON.stringify({ hide: true }) }),
  renameDeck: (deckId: string, name: string) =>
    call<{ id: string; name: string }>(recordUrl(DECKS, deckId), { method: "PATCH", body: JSON.stringify({ name }) }),
  getTrends: (days: number, mode: AdminRecMode | null) => {
    const query = new URLSearchParams({ days: String(days) });
    if (mode) query.set("mode", mode);
    return call<AdminTrends>(`/api/admin/trends?${query}`);
  },
  getStepCounts: (days: number) => call<AdminStepCounts>(`/api/admin/steps?days=${days}`),
  getBuyCounts: (days: number) => call<AdminBuyCounts>(`/api/admin/buy-presses?days=${days}`),
  getWeeklyBuilders: () => call<AdminBuilderWeek[]>("/api/admin/weekly-builders"),
  getServiceHealth: (hours: number) => call<AdminServiceHealth>(`/api/admin/health?hours=${hours}`),
  revalidatePage: (path: string) => call<{ path: string }>(REVALIDATE, { method: "POST", body: JSON.stringify({ path }) }),
  getSettings: () => call<AdminSetting[]>(SETTINGS),
  getBuildExplainer: () => call<AdminBuildExplainer>("/api/admin/build-explainer"),
  /** The project's ticket list (docs/tasks_open.md, docs/tasks_closed.md), live from `develop` on Vercel. */
  getTickets: () => call<AdminTicketBoard>("/api/admin/tickets"),
  saveSetting: (input: UpdateAdminSettingInput) =>
    call<{ key: string; updatedAt: string }>(SETTINGS, { method: "PUT", body: JSON.stringify(input) }),
  /** Our Game Changer list (T141), and one card added, moved or (category null) removed. */
  getGameChangers: () => call<AdminGameChangerList>(GAME_CHANGERS),
  setGameChanger: (input: SetAdminGameChangerInput) =>
    call<{ changed: boolean }>(GAME_CHANGERS, { method: "PUT", body: JSON.stringify(input) }),
  /** The line under the site header: read as stored, set, or (an empty text) cleared. */
  getSiteAlert: () => call<SiteAlert | null>(SITE_ALERT),
  setSiteAlert: (input: SetAdminSiteAlertInput) => call<SiteAlert | null>(SITE_ALERT, { method: "PUT", body: JSON.stringify(input) }),
};

/** What an admin may change on an account. Everything else about it belongs to its owner. */
export type AdminUserEdit = Pick<AdminUser, "displayName" | "isAdmin" | "adminNote" | "banned">;

/**
 * Only what the form actually changed. The API applies the fields it is given and leaves the rest alone, so sending
 * the whole record back would let one admin's stale form undo another's edit.
 */
function changedUserFields(next: AdminUserEdit, previous: AdminUserEdit): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const changed = (key: keyof AdminUserEdit) => next[key] !== previous[key];

  if (changed("displayName")) body.displayName = emptyToNull(next.displayName);
  if (changed("banned")) body.banned = Boolean(next.banned);
  // The note lives on the platform_admins row, so it only travels with a grant: editing the note of somebody who is
  // still an admin is a re-grant with new text, and clearing the toggle drops the row and the note with it.
  if (changed("isAdmin") || (next.isAdmin && changed("adminNote"))) {
    body.isAdmin = Boolean(next.isAdmin);
    if (next.isAdmin) body.adminNote = emptyToNull(next.adminNote);
  }
  return body;
}

const emptyToNull = (value: string | null | undefined) => {
  const trimmed = (value ?? "").trim();
  return trimmed === "" ? null : trimmed;
};
