"use client";

import type { DataProvider, GetListParams, GetManyReferenceParams, RaRecord } from "react-admin";
import { HttpError } from "react-admin";
import {
  ADMIN_AUDIT_PAGE,
  ADMIN_DECK_PAGE,
  ADMIN_USER_SORTS,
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
  AdminWorkerSchedule,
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
  type AdminErrorMuted,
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
 * React Admin talks to our own /api/admin routes, not to Supabase directly.
 *
 * Why not `ra-supabase` and PostgREST from the browser: the admin list joins `auth.users`, which no API role can read,
 * and every admin write is a security-definer function with guards rather than a table update. Routing through the app
 * keeps all of that server-side, keeps the session in the same http-only cookies the rest of the site uses, and means
 * the admin bundle carries no Supabase credentials or query building at all.
 *
 * The React Admin resources are `users`, `tags`, `sync-runs` and `accept-rates`. `platform-admins` is `users` with the
 * admins-only filter pinned on, so the menu can offer "who has access" without a second endpoint to keep in step.
 * Every other screen (the home, the inboxes, crawls, the audit log, public decks, health, settings, Game Changers, the site alert) reads its own
 * /api/admin routes through the named methods below, outside React Admin's resource model.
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
const REPORTS = "/api/admin/reports";
const ERRORS = "/api/admin/errors";

/** Rows per "More" on the reports, error tickets and crawled decks screens. */
export const INBOX_PAGE = 25;

/** React Admin's default page size, used when a list asks without saying. */
const DEFAULT_PER_PAGE = 25;

interface Failure {
  ok: false;
  error: { code: string; message: string; fieldErrors?: Record<string, string> };
}
type Envelope<T> = { ok: true; data: T } | Failure;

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
    const error = body && body.ok === false ? body.error : undefined;
    throw new HttpError(error?.message ?? `Request failed (${response.status}).`, response.status, error?.fieldErrors);
  }
  return body.data;
}

/** React Admin sorts by the field names it shows; the database sorts by its own. Anything unmapped falls back. */
const USER_SORT_FIELDS: Record<string, (typeof ADMIN_USER_SORTS)[number]> = {
  createdAt: "created_at",
  lastSeenAt: "last_seen_at",
  adminSince: "admin_since",
  email: "email",
  displayName: "display_name",
  deckCount: "deck_count",
  collectionCount: "collection_count",
  journeyCount: "journey_count",
  cardsJudged: "cards_judged",
};

const TAG_SORT_FIELDS: Record<string, AdminTagSort> = {
  cardCount: "card_count",
  label: "label",
  slug: "slug",
  idf: "idf",
  disabledAt: "disabled_at",
};

type ListParams = GetListParams | GetManyReferenceParams;

/** Paging and direction, shared by every list. */
function pageQuery(params: ListParams): URLSearchParams {
  const { page = 1, perPage = DEFAULT_PER_PAGE } = params.pagination ?? {};
  return new URLSearchParams({
    order: params.sort?.order === "ASC" ? "ASC" : "DESC",
    offset: String((page - 1) * perPage),
    limit: String(perPage),
  });
}

const searchText = (params: ListParams) => (typeof params.filter?.q === "string" ? params.filter.q.trim() : "");
const filterText = (params: ListParams, key: string) => {
  const value: unknown = params.filter?.[key];
  return typeof value === "string" && value !== "" ? value : null;
};

const recordUrl = (base: string, id: unknown) => `${base}/${encodeURIComponent(String(id))}`;

/** One resource's endpoints, so the provider below is a dispatcher and each resource says only what differs. */
interface ResourceApi {
  list(resource: string, params: ListParams): Promise<{ data: RaRecord[]; total: number }>;
  one(id: unknown): Promise<RaRecord>;
  update(id: unknown, data: Record<string, unknown>, previous: Record<string, unknown> | undefined): Promise<RaRecord>;
  remove(id: unknown): Promise<RaRecord>;
}

const refuse = (message: string) => async (): Promise<never> => {
  throw new HttpError(message, 400);
};

const users: ResourceApi = {
  async list(resource, params) {
    const query = pageQuery(params);
    query.set("sort", USER_SORT_FIELDS[params.sort?.field ?? ""] ?? "created_at");
    const search = searchText(params);
    if (search) query.set("q", search);
    if (resource === "platform-admins" || params.filter?.adminsOnly === true) query.set("adminsOnly", "1");
    if (params.filter?.bannedOnly === true) query.set("bannedOnly", "1");
    const page = await call<AdminUserPage>(`${USERS}?${query}`);
    return { data: page.users, total: page.total };
  },
  one: (id) => call<AdminUser>(recordUrl(USERS, id)),
  update: (id, data, previous) =>
    call<AdminUser>(recordUrl(USERS, id), {
      method: "PATCH",
      body: JSON.stringify(changedUserFields(data as Partial<AdminUser>, previous as Partial<AdminUser> | undefined)),
    }),
  // Never through React Admin's own Delete: an account is deleted only from its page's danger section, which asks for
  // its email (deleteUser below).
  remove: refuse("Delete an account from the danger section at the bottom of its Edit page."),
};

const tags: ResourceApi = {
  async list(_resource, params) {
    const query = pageQuery(params);
    query.set("sort", TAG_SORT_FIELDS[params.sort?.field ?? ""] ?? "card_count");
    const search = searchText(params);
    if (search) query.set("q", search);
    if (params.filter?.disabledOnly === true) query.set("disabledOnly", "1");
    if (params.filter?.functionalOnly === true) query.set("functionalOnly", "1");
    const page = await call<AdminTagPage>(`${TAGS}?${query}`);
    return { data: page.tags, total: page.total };
  },
  one: (id) => call<AdminTag>(recordUrl(TAGS, id)),
  // The switch travels every time; the reason only matters while the tag is off, and the database drops it otherwise.
  update: (id, data) => {
    const disabled = Boolean(data.disabled);
    const disabledReason = disabled ? emptyToNull(data.disabledReason as string | null | undefined) : null;
    return call<AdminTag>(recordUrl(TAGS, id), { method: "PATCH", body: JSON.stringify({ disabled, disabledReason }) });
  },
  remove: refuse("Tags come from Scryfall Tagger. Switch one off instead of deleting it."),
};

const syncRuns: ResourceApi = {
  async list(_resource, params) {
    const query = pageQuery(params);
    const job = filterText(params, "job");
    const status = filterText(params, "status");
    if (job) query.set("job", job);
    if (status) query.set("status", status);
    const page = await call<AdminSyncRunPage>(`${SYNC_RUNS}?${query}`);
    return { data: page.runs, total: page.total };
  },
  one: (id) => call<AdminSyncRun>(recordUrl(SYNC_RUNS, id)),
  update: refuse("Sync runs are written by the worker and can't be changed here."),
  remove: refuse("Sync runs are the worker's history and can't be deleted here."),
};

/** One read of every row: a few dozen at most, so the list shows them all on one page. */
const acceptRates: ResourceApi = {
  async list(_resource, params) {
    const query = new URLSearchParams();
    const mode = filterText(params, "mode");
    const days: unknown = params.filter?.days;
    if (mode) query.set("mode", mode);
    if (typeof days === "number" || typeof days === "string") query.set("days", String(days));
    const rows = await call<AdminAcceptRate[]>(`${ACCEPT_RATES}?${query}`);
    return { data: rows, total: rows.length };
  },
  one: refuse("Accept rates are a list; there is nothing more to show per row."),
  update: refuse("Accept rates are counted from recorded events and can't be changed."),
  remove: refuse("Accept rates are counted from recorded events and can't be deleted."),
};

const RESOURCES: Record<string, ResourceApi> = {
  "accept-rates": acceptRates,
  users,
  "platform-admins": users,
  tags,
  "sync-runs": syncRuns,
};

function api(resource: string): ResourceApi {
  const found = RESOURCES[resource];
  if (!found) throw new HttpError(`Unknown admin resource: ${resource}.`, 404);
  return found;
}

const provider = {
  getList: (resource: string, params: GetListParams) => api(resource).list(resource, params),
  getManyReference: (resource: string, params: GetManyReferenceParams) => api(resource).list(resource, params),

  async getOne(resource: string, params: { id: unknown }) {
    return { data: await api(resource).one(params.id) };
  },

  // Used by reference fields; the list endpoints have no "several ids" mode, so this asks for each in turn. Admin
  // pages show a handful of records at a time, so the round trips are affordable and the endpoints stay simple.
  async getMany(resource: string, params: { ids: unknown[] }) {
    return { data: await Promise.all(params.ids.map((id) => api(resource).one(id))) };
  },

  async update(resource: string, params: { id: unknown; data: Record<string, unknown>; previousData?: Record<string, unknown> }) {
    return { data: await api(resource).update(params.id, params.data, params.previousData) };
  },

  async updateMany(resource: string, params: { ids: unknown[]; data: Record<string, unknown> }) {
    for (const id of params.ids) await api(resource).update(id, params.data, undefined);
    return { data: params.ids };
  },

  async delete(resource: string, params: { id: unknown }) {
    return { data: await api(resource).remove(params.id) };
  },

  async deleteMany(resource: string, params: { ids: unknown[] }) {
    for (const id of params.ids) await api(resource).remove(id);
    return { data: params.ids };
  },

  // Accounts are created by signing up, tags by Tagger and runs by the worker: nothing here is made by hand. React
  // Admin needs the method to exist, so it says so rather than half-working.
  async create() {
    throw new HttpError("Nothing in the admin area is created by hand.", 400);
  },

  // Reads of one account's private data, outside React Admin's resource model: each call writes an audit row in the
  // database, so the screens call these themselves, once, when the tab that shows them opens.
  getUserDecks: (userId: string) => call<AdminUserDeck[]>(`${recordUrl(USERS, userId)}/decks`),
  getDeckCards: (deckId: string) => call<AdminDeckCard[]>(`${recordUrl(DECKS, deckId)}/cards`),
  getUserCollection: (userId: string) => call<AdminUserCollection>(`${recordUrl(USERS, userId)}/collection`),
  searchUserCollection: (userId: string, search: string, offset: number) =>
    call<AdminCollectionItemPage>(
      `${recordUrl(USERS, userId)}/collection/items?${new URLSearchParams({ search, offset: String(offset) })}`,
    ),
  /** Deletes an account for good, from its page's danger section; `confirm` is its email as typed (its id when it has none). */
  deleteUser: (id: string, confirm: string) =>
    call<AdminUser>(recordUrl(USERS, id), { method: "DELETE", body: JSON.stringify({ confirm }) }),

  // The admin home: counts and status, no player's data, so no audit row and free to refresh; and its two switches,
  // Run now and whether TopDeck counts.
  getSiteStats: () => call<AdminSiteStats>(HOME),
  getOpenCounts: () => call<{ reports: number; errors: number }>("/api/admin/open-counts"),
  getCrawlSources: async () => (await call<{ sources: AdminCrawlSource[] }>(`${CRAWLS}/sources`)).sources,
  getWorkerSchedule: () => call<AdminWorkerSchedule>(WORKER),
  getLatestSyncRuns: () => call<AdminSyncRun[]>(`${SYNC_RUNS}/latest`),
  requestWorkerRun: (duty: string) =>
    call<{ duty: string; requestedAt: string }>(`${WORKER}/run`, { method: "POST", body: JSON.stringify({ duty }) }),
  getTopdeckOverview: () => call<AdminTopdeckOverview>(TOPDECK),
  setTopdeckCounted: (counted: boolean) => call<AdminTopdeckOverview>(TOPDECK, { method: "POST", body: JSON.stringify({ counted }) }),

  // The inboxes and the crawl corpus: screens of their own, paged by "More" rather than by React Admin's list.
  // A report also reads the error tickets around it.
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

  // The other screens of their own: the audit log, public decks, trends, health, settings and the page cache.
  getAuditLog: (filter: { action: string | null; userId: string | null }, before: number | null) => {
    const query = new URLSearchParams({ limit: String(ADMIN_AUDIT_PAGE) });
    if (filter.action) query.set("action", filter.action);
    if (filter.userId) query.set("userId", filter.userId);
    if (before !== null) query.set("before", String(before));
    return call<AdminAuditPage>(`/api/admin/audit-log?${query}`);
  },
  getPublicDecks: (search: string, before: AdminDeckPage["nextBefore"]) => {
    const query = new URLSearchParams({ limit: String(ADMIN_DECK_PAGE) });
    if (search) query.set("search", search);
    if (before) {
      query.set("beforeUpdated", before.updatedAt);
      query.set("beforeId", before.id);
    }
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

/** The error list's filters, as the screen holds them. */
export interface AdminErrorFilter {
  openOnly: boolean;
  level: "error" | "warning" | null;
  source: "server" | "client" | null;
  area: string | null;
  muted: AdminErrorMuted;
  sort: AdminErrorSort;
}

/** The provider's own methods beside React Admin's, for `useDataProvider<AdminDataProvider>()`. */
export type AdminDataProvider = DataProvider &
  Pick<
    typeof provider,
    | "getUserDecks"
    | "getDeckCards"
    | "getUserCollection"
    | "searchUserCollection"
    | "getSiteStats"
    | "getOpenCounts"
    | "getCrawlSources"
    | "getWorkerSchedule"
    | "getLatestSyncRuns"
    | "requestWorkerRun"
    | "getTopdeckOverview"
    | "setTopdeckCounted"
    | "getReports"
    | "setReportResolved"
    | "replyToReport"
    | "getReportErrors"
    | "deleteUser"
    | "revalidatePage"
    | "getErrorTickets"
    | "getErrorEvents"
    | "resolveErrors"
    | "getErrorTriage"
    | "muteErrors"
    | "unmuteErrors"
    | "setErrorResolved"
    | "getCrawledDecks"
    | "getCrawledDeckCards"
    | "getAuditLog"
    | "getPublicDecks"
    | "getTrends"
    | "getServiceHealth"
    | "getSettings"
    | "getBuildExplainer"
    | "getTickets"
    | "saveSetting"
    | "getGameChangers"
    | "setGameChanger"
    | "getSiteAlert"
    | "setSiteAlert"
    | "hideDeck"
    | "renameDeck"
  >;

/**
 * One cast, at the boundary. `DataProvider`'s methods are generic in the record type, so a provider that returns
 * concrete record types can't satisfy them structurally — every real-world provider casts here. The per-resource
 * types above are the ones that matter.
 */
export const adminDataProvider = provider as unknown as AdminDataProvider;

/**
 * Only what the form actually changed. The API applies the fields it is given and leaves the rest alone, so sending
 * the whole record back would let one admin's stale form undo another's edit.
 */
function changedUserFields(next: Partial<AdminUser>, previous: Partial<AdminUser> | undefined): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const changed = <K extends keyof AdminUser>(key: K) => previous === undefined || next[key] !== previous[key];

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
