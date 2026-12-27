import type { ApiError } from "@mtg/core/contract";
import type { CrawlClaim } from "@mtg/core/crawl";
import { normalizeName } from "@mtg/core/parse";
import type { SwitchableSource } from "@mtg/core/worker";
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  ListAdminAcceptRatesInput,
  ListAdminAuditLogInput,
  ListAdminDecksInput,
  GetAdminTrendsInput,
  GetAdminStepsInput,
  ListAdminCrawledDecksInput,
  ListAdminErrorTicketsInput,
  ListAdminFeedbackReportsInput,
  ListAdminSyncRunsInput,
  ListAdminTagsInput,
  ListAdminUsersInput,
  SearchAdminCollectionInput,
  UpdateAdminTagInput,
  UpdateAdminUserInput,
  UpdateAdminSettingInput,
  SetAdminGameChangerInput,
  SetAdminSiteAlertInput,
} from "@/lib/admin/schemas";
import type { AdminSetting } from "@/lib/admin/settings";
import { parseSiteAlert, type SiteAlert } from "@/lib/site-alert";
import type {
  AdminAcceptRate,
  AdminAuditPage,
  AdminDeckPage,
  AdminTrends,
  AdminBuilderWeek,
  AdminStepCounts,
  AdminBuyCounts,
  AdminErrorTriage,
  AdminReportErrorTicket,
  AdminServiceHealth,
  AdminCollectionItemPage,
  AdminCrawledDeckCard,
  AdminCrawledDeckPage,
  AdminCrawlSource,
  AdminDeckCard,
  AdminErrorEvent,
  AdminErrorTicket,
  AdminErrorTicketPage,
  AdminFeedbackReply,
  AdminFeedbackReportPage,
  AdminRecMode,
  AdminSiteStats,
  AdminWorkerSchedule,
  AdminTopdeckOverview,
  AdminSyncJob,
  AdminSyncRun,
  AdminSyncRunPage,
  AdminSyncStatus,
  AdminTag,
  AdminTagPage,
  AdminUser,
  AdminUserCollection,
  AdminUserDeck,
  AdminUserPage,
  AdminGameChangerList,
  AdminGameChangerCategory,
} from "@/lib/admin/types";
import { ADMIN_CRAWL_SOURCES, type AdminCrawlRun, ADMIN_SHOWN_ONLY_MODES } from "@/lib/admin/types";
import { createAuthClient, getCurrentUser, type CurrentUser } from "./auth";
import { fetchCardsById, toCardSummary } from "./cards";
import { forgetBracketCards } from "./brackets";
import { emailConfigured } from "./email";
import type { Database } from "./database.types";
import { logError } from "./error-log";

export type AuthedClient = SupabaseClient<Database>;

/**
 * The admin area's server side. Everything here runs as the *visitor*, not as the service role: `is_platform_admin()`
 * and the `admin_*` functions check `auth.uid()` themselves, so the secret key is never involved and a stolen
 * deployment environment buys nobody admin access. The check below is a second lock on the same door — the database
 * is the one that has to hold.
 */

export interface AdminSession {
  db: AuthedClient;
  user: CurrentUser;
}

/**
 * The signed-in platform admin, or the error to return.
 *
 * A signed-in non-admin gets NOT_FOUND rather than a refusal: the admin area answers exactly as if it did not exist,
 * so its presence can't be confirmed by poking at it. `proxy.ts` rewrites /admin the same way, for the same reason.
 */
export async function requirePlatformAdmin(): Promise<AdminSession | { error: ApiError }> {
  const user = await getCurrentUser();
  if (!user) return { error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } };

  const db = await createAuthClient();
  const { data, error } = await db.rpc("is_platform_admin", { p_user: user.id });
  if (error) {
    logError({ area: "admin.check", error });
    return { error: { code: "UPSTREAM_UNAVAILABLE", message: "Couldn't check your access. Try again in a moment." } };
  }
  if (!data) return { error: { code: "NOT_FOUND", message: "Not found." } };
  return { db, user };
}

/** Whether the signed-in visitor may reach /admin. For pages and nav links; the API uses requirePlatformAdmin. */
export async function isPlatformAdmin(): Promise<boolean> {
  const session = await requirePlatformAdmin();
  return !("error" in session);
}

export async function listAdminUsers(db: AuthedClient, input: ListAdminUsersInput): Promise<AdminUserPage> {
  const { data, error } = await db.rpc("admin_list_users", {
    p_user_id: input.userId,
    p_search: input.search,
    p_admins_only: input.adminsOnly,
    // Named only when set, so a deploy ahead of the migration that adds it still lists users.
    ...(input.bannedOnly ? { p_banned_only: true } : {}),
    p_sort: input.sort,
    p_ascending: input.ascending,
    p_offset: input.offset,
    p_limit: input.limit,
  });
  if (error) throw asAdminError(error, "admin.listUsers");

  const rows = data ?? [];
  const first = rows[0];
  return {
    users: rows.map(toAdminUser),
    // Every row carries the same window count; with no rows there is nothing to page through.
    total: first ? Number(first.total_count) : 0,
  };
}

export async function getAdminUser(db: AuthedClient, id: string): Promise<AdminUser | null> {
  const { users } = await listAdminUsers(db, { userId: id, adminsOnly: false, sort: "created_at", ascending: false, offset: 0, limit: 1 });
  return users[0] ?? null;
}

/**
 * Applies only the fields the caller sent, one database function per kind of change, so each keeps its own guard and
 * writes its own audit row. Admin membership is applied last: banning or renaming an account that is about to lose
 * admin should not be refused by the "revoke first" rule on the way through.
 */
export async function updateAdminUser(db: AuthedClient, id: string, input: UpdateAdminUserInput): Promise<void> {
  if (input.displayName !== undefined) {
    const { error } = await db.rpc("admin_set_display_name", { p_user_id: id, p_display_name: input.displayName ?? "" });
    if (error) throw asAdminError(error, "admin.setDisplayName");
  }
  if (input.isAdmin !== undefined) {
    const { error } = await db.rpc("admin_set_platform_admin", {
      p_user_id: id,
      p_is_admin: input.isAdmin,
      ...(input.adminNote == null ? {} : { p_note: input.adminNote }),
    });
    if (error) throw asAdminError(error, "admin.setPlatformAdmin");
  }
  if (input.banned !== undefined) {
    const { error } = await db.rpc("admin_set_user_banned", { p_user_id: id, p_banned: input.banned });
    if (error) throw asAdminError(error, "admin.setUserBanned");
  }
}

export async function deleteAdminUser(db: AuthedClient, id: string): Promise<void> {
  const { error } = await db.rpc("admin_delete_user", { p_user_id: id });
  if (error) throw asAdminError(error, "admin.deleteUser");
}

/**
 * A guard the database raised, carried up with the message it chose. Those messages are written for the admin reading
 * them ("Remove platform admin access before deleting this account."), so they are shown rather than swallowed.
 */
export class AdminError extends Error {
  constructor(
    message: string,
    readonly code: ApiError["code"],
  ) {
    super(message);
    this.name = "AdminError";
  }
}

interface PostgrestError {
  code?: string;
  message: string;
}

/** A database refusal as the admin API reports it; anything unexpected is logged under `area`, named after what failed. */
export function asAdminError(error: PostgrestError, area: `admin.${string}`): Error {
  switch (error.code) {
    // insufficient_privilege: the caller lost admin between the guard and the call.
    case "42501":
      return new AdminError("Not found.", "NOT_FOUND");
    // no_data_found: the account is already gone.
    case "P0002":
      return new AdminError(error.message, "NOT_FOUND");
    // check_violation: one of the rules the functions enforce, phrased for a person.
    case "23514":
      return new AdminError(error.message, "VALIDATION");
    default:
      logError({ area, error, code: error.code });
      return new AdminError("That didn't work. Try again in a moment.", "UPSTREAM_UNAVAILABLE");
  }
}

function toAdminUser(row: Database["public"]["Functions"]["admin_list_users"]["Returns"][number]): AdminUser {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    isAdmin: row.is_admin,
    adminNote: row.admin_note,
    adminSince: row.admin_since,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    emailConfirmedAt: row.email_confirmed_at,
    banned: row.banned_until != null && Date.parse(row.banned_until) > Date.now(),
    bannedUntil: row.banned_until,
    deckCount: row.deck_count,
    privateDeckCount: row.private_deck_count,
    collectionCount: row.collection_count,
    copiesOwned: Number(row.copies_owned),
    collectionShared: row.collection_shared,
    lastImportAt: row.last_import_at,
    journeyCount: row.journey_count,
    journeysPasted: row.journeys_pasted,
    journeysBuilt: row.journeys_built,
    cardsJudged: row.cards_judged,
    errorCount: row.error_count,
  };
}

// ---------------------------------------------------------------------------
// Tags: the kill switch
// ---------------------------------------------------------------------------

export async function listAdminTags(db: AuthedClient, input: ListAdminTagsInput): Promise<AdminTagPage> {
  const { data, error } = await db.rpc("admin_list_tags", {
    ...(input.tagId ? { p_tag_id: input.tagId } : {}),
    ...(input.search ? { p_search: input.search } : {}),
    p_disabled_only: input.disabledOnly,
    p_functional_only: input.functionalOnly,
    p_sort: input.sort,
    p_ascending: input.ascending,
    p_offset: input.offset,
    p_limit: input.limit,
  });
  if (error) throw asAdminError(error, "admin.listTags");
  const rows = data ?? [];
  return { tags: rows.map(toAdminTag), total: rows[0] ? Number(rows[0].total_count) : 0 };
}

export async function getAdminTag(db: AuthedClient, id: string): Promise<AdminTag | null> {
  const { tags } = await listAdminTags(db, {
    tagId: id,
    disabledOnly: false,
    functionalOnly: false,
    sort: "card_count",
    ascending: false,
    offset: 0,
    limit: 1,
  });
  return tags[0] ?? null;
}

/** Throws the switch. The database records who, when and why, and writes the audit row. */
export async function setAdminTagDisabled(db: AuthedClient, id: string, input: UpdateAdminTagInput): Promise<void> {
  const { error } = await db.rpc("admin_set_tag_disabled", {
    p_tag_id: id,
    p_disabled: input.disabled,
    ...(input.disabledReason ? { p_reason: input.disabledReason } : {}),
  });
  if (error) throw asAdminError(error, "admin.setTagDisabled");
}

function toAdminTag(row: Database["public"]["Functions"]["admin_list_tags"]["Returns"][number]): AdminTag {
  return {
    id: row.id,
    slug: row.slug,
    label: row.label,
    description: row.description,
    cardCount: row.card_count,
    idf: row.idf,
    isFunctional: row.is_functional,
    disabled: row.disabled,
    disabledReason: row.disabled_reason,
    disabledByEmail: row.disabled_by_email,
    disabledAt: row.disabled_at,
  };
}

// ---------------------------------------------------------------------------
// Sync runs
// ---------------------------------------------------------------------------

type DbSyncJob = Database["public"]["Enums"]["sync_job"];
type DbSyncStatus = Database["public"]["Enums"]["sync_status"];

/**
 * Compile-time proof that the filter lists in `lib/admin/types.ts` name exactly the database's enum values: a job
 * added in a migration and missed there (or the reverse) fails the typecheck here rather than going unfilterable.
 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const JOBS_MATCH: Same<AdminSyncJob, DbSyncJob> = true;
const STATUSES_MATCH: Same<AdminSyncStatus, DbSyncStatus> = true;
void JOBS_MATCH;
void STATUSES_MATCH;

/** Places in a list past this aren't reported: hardly anyone looks that far down. */
const ACCEPT_RATE_MAX_POSITION = 20;

/** Accept rate per kind of list and position over the last `days` days (T065). */
export async function listAdminAcceptRates(db: AuthedClient, input: ListAdminAcceptRatesInput): Promise<AdminAcceptRate[]> {
  const { data, error } = await db.rpc("admin_rec_accept_rates", {
    p_days: input.days,
    ...(input.mode ? { p_mode: input.mode } : {}),
    p_max_position: ACCEPT_RATE_MAX_POSITION,
  });
  if (error) throw asAdminError(error, "admin.listAcceptRates");
  return (data ?? []).map((row) => {
    const mode = row.mode as AdminRecMode;
    const shown = Number(row.shown);
    const accepted = Number(row.accepted);
    return {
      id: `${row.mode}:${row.position}`,
      mode,
      position: row.position,
      shown,
      accepted,
      declined: Number(row.declined),
      acceptRate: shown > 0 && !ADMIN_SHOWN_ONLY_MODES.includes(mode) ? accepted / shown : null,
    };
  });
}

export async function listAdminSyncRuns(db: AuthedClient, input: ListAdminSyncRunsInput): Promise<AdminSyncRunPage> {
  const { data, error } = await db.rpc("admin_list_sync_runs", {
    ...(input.runId ? { p_run_id: input.runId } : {}),
    ...(input.job ? { p_job: input.job } : {}),
    ...(input.status ? { p_status: input.status } : {}),
    p_ascending: input.ascending,
    p_offset: input.offset,
    p_limit: input.limit,
  });
  if (error) throw asAdminError(error, "admin.listSyncRuns");
  const rows = data ?? [];
  return { runs: rows.map(toAdminSyncRun), total: rows[0] ? Number(rows[0].total_count) : 0 };
}

/** The newest run of every job that has run, one round trip (`admin_latest_sync_runs`). */
export async function listAdminLatestSyncRuns(db: AuthedClient): Promise<AdminSyncRun[]> {
  const { data, error } = await db.rpc("admin_latest_sync_runs");
  if (error) throw asAdminError(error, "admin.listLatestSyncRuns");
  return (data ?? []).map(toAdminSyncRun);
}

export async function getAdminSyncRun(db: AuthedClient, id: number): Promise<AdminSyncRun | null> {
  const { runs } = await listAdminSyncRuns(db, { runId: id, ascending: false, offset: 0, limit: 1 });
  return runs[0] ?? null;
}

type SyncRunRow = Omit<Database["public"]["Functions"]["admin_list_sync_runs"]["Returns"][number], "total_count">;

function toAdminSyncRun(row: SyncRunRow): AdminSyncRun {
  return {
    id: Number(row.id),
    job: row.job as AdminSyncJob,
    status: row.status as AdminSyncStatus,
    sourceUri: row.source_uri,
    sourceUpdatedAt: row.source_updated_at,
    workerId: row.worker_id,
    startedAt: row.started_at,
    heartbeatAt: row.heartbeat_at,
    finishedAt: row.finished_at,
    rowsRead: Number(row.rows_read),
    rowsChanged: Number(row.rows_changed),
    metrics: isRecord(row.metrics) ? row.metrics : null,
    error: row.error,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The admin home's site numbers: accounts, decks, collections, recent imports and what is open in the inboxes. Live
 * counts on every load; each is a small table or an index read in `admin_site_stats`.
 */
export async function getAdminSiteStats(db: AuthedClient): Promise<AdminSiteStats> {
  const { data, error } = await db.rpc("admin_site_stats");
  if (error) throw asAdminError(error, "admin.getSiteStats");
  return data as unknown as AdminSiteStats;
}

/** The worker's schedule, each scheduled job's last start and success, the crawl sources and the waiting asks. */
export async function getAdminWorkerSchedule(db: AuthedClient): Promise<AdminWorkerSchedule> {
  const { data, error } = await db.rpc("admin_worker_schedule");
  if (error) throw asAdminError(error, "admin.getWorkerSchedule");
  return data as unknown as AdminWorkerSchedule;
}

/** Asks the worker to run a duty on its next pass; one waiting ask per duty, so asking twice changes nothing. */
export async function requestAdminWorkerRun(db: AuthedClient, duty: string): Promise<{ duty: string; requestedAt: string }> {
  const { data, error } = await db.rpc("admin_request_worker_run", { p_duty: duty });
  if (error) throw asAdminError(error, "admin.requestWorkerRun");
  return data as unknown as { duty: string; requestedAt: string };
}

/** Switches a source that refused us back on. False when it was on already, and then nothing was written. */
export async function enableAdminSource(db: AuthedClient, source: SwitchableSource): Promise<boolean> {
  const { data, error } = await db.rpc("admin_enable_source", { p_source: source });
  if (error) throw asAdminError(error, "admin.enableSource");
  return data;
}

/** The TopDeck panel's numbers and whether recommendations count TopDeck's decks. */
export async function getAdminTopdeckOverview(db: AuthedClient): Promise<AdminTopdeckOverview> {
  const { data, error } = await db.rpc("admin_topdeck_overview");
  if (error) throw asAdminError(error, "admin.getTopdeckOverview");
  return data as unknown as AdminTopdeckOverview;
}

/**
 * Throws the switch that lets TopDeck's decks reach recommendations. The function queues their commanders for the
 * worker, so the change lands at its next collation pass; answers with the panel's numbers after it.
 */
export async function setAdminTopdeckCounted(db: AuthedClient, counted: boolean): Promise<AdminTopdeckOverview> {
  const { data, error } = await db.rpc("admin_set_topdeck_counted", { p_counted: counted });
  if (error) throw asAdminError(error, "admin.setTopdeckCounted");
  return data as unknown as AdminTopdeckOverview;
}

/**
 * The crawled corpus, for /admin/crawls.
 *
 * Like every other read here, this runs as the *visitor*: the three `admin_*` crawl functions check
 * `is_platform_admin()` themselves, and `corpus` is reachable no other way — it is off PostgREST's exposed schema
 * list precisely because it holds third-party decklists.
 */
export async function listAdminCrawlSources(db: AuthedClient): Promise<AdminCrawlSource[]> {
  const { data, error } = await db.rpc("admin_crawl_overview");
  if (error) throw asAdminError(error, "admin.listCrawlSources");
  // A source that was given up keeps its row in the database; only the ones in use are shown.
  const rows = (data ?? []).filter((row) => ADMIN_CRAWL_SOURCES.includes(row.source));
  return rows.map((row) => ({
    source: row.source,
    decks: Number(row.decks),
    lastFetchedAt: row.last_fetched_at,
    disabled: row.disabled,
    disabledReason: row.disabled_reason,
    probeOkAt: row.probe_ok_at,
    runningRunId: row.running_run_id === null ? null : Number(row.running_run_id),
    claimedAt: row.claimed_at,
    // A database a release behind doesn't say; a claim is then taken for a live one.
    claim: (row.claim as CrawlClaim | undefined) ?? (row.running_run_id === null ? "free" : "held"),
    // A source that has never run has no last run, rather than a run full of nulls.
    lastRun:
      row.last_run_id === null
        ? null
        : {
            id: Number(row.last_run_id),
            state: row.last_run_state ?? "unknown",
            startedAt: row.last_run_started_at ?? "",
            finishedAt: row.last_run_finished_at,
            decksWritten: row.last_run_decks_written ?? 0,
            error: row.last_run_error,
            progressAt: row.last_run_progress_at,
            commandersVisited: row.last_run_commanders_visited ?? 0,
            throttles: row.last_run_throttles ?? 0,
            skippedMalformed: row.last_run_skipped_malformed ?? 0,
          },
  }));
}

export async function listAdminCrawledDecks(db: AuthedClient, input: ListAdminCrawledDecksInput): Promise<AdminCrawledDeckPage> {
  const { data, error } = await db.rpc("admin_list_crawled_decks", {
    ...(input.source ? { p_source: input.source } : {}),
    ...(input.search ? { p_search: input.search } : {}),
    p_offset: input.offset,
    p_limit: input.limit,
  });
  if (error) throw asAdminError(error, "admin.listCrawledDecks");
  const rows = data ?? [];
  return {
    decks: rows.map((row) => ({
      id: Number(row.id),
      source: row.source,
      sourceDeckId: row.source_deck_id,
      commanderNames: row.commander_names ?? [],
      deckSize: row.deck_size,
      distinctCards: row.distinct_cards,
      listedUpdatedAt: row.listed_updated_at,
      lastUpdatedAt: row.last_updated_at,
      fetchedAt: row.fetched_at,
      contentHash: row.content_hash,
    })),
    // The same on every row; past the last deck there are no rows, and no more.
    hasMore: rows[0]?.has_more ?? false,
  };
}

export async function getAdminCrawledDeckCards(db: AuthedClient, deckId: number): Promise<AdminCrawledDeckCard[]> {
  const { data, error } = await db.rpc("admin_crawled_deck_cards", { p_deck_id: deckId });
  if (error) throw asAdminError(error, "admin.getCrawledDeckCards");
  return (data ?? []).map((row) => ({
    oracleId: row.oracle_id,
    name: row.name,
    typeLine: row.type_line,
    quantity: row.quantity,
  }));
}

/** The shape `admin_user_decks` returns for each deck, before commander ids become names. */
interface UserDeckRow {
  id: string;
  code: string;
  name: string;
  isPublic: boolean;
  isBuilt: boolean;
  commanderIds: number[];
  cardCount: number;
  bracket: number | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Every deck one account saved, public or private, for the user page's Decks tab. Each call writes one audit row in
 * the database, so the tab asks only when it is opened.
 *
 * Commander names and the deck page path are resolved here, from the catalog, rather than in SQL: the path is the
 * same `/decks/<commander slug>/<code>` the rest of the app links to, and the slug segment is decoration that only
 * the app knows how to fall back on.
 */
export async function getAdminUserDecks(db: AuthedClient, userId: string): Promise<AdminUserDeck[]> {
  const { data, error } = await db.rpc("admin_user_decks", { p_user_id: userId });
  if (error) throw asAdminError(error, "admin.getUserDecks");
  const rows = (Array.isArray(data) ? data : []) as unknown as UserDeckRow[];

  const commanders = await commanderCards(
    db,
    rows.flatMap((row) => row.commanderIds),
  );

  return rows.map((row) => {
    const lead = commanders.get(row.commanderIds[0] ?? -1);
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      isPublic: row.isPublic,
      isBuilt: row.isBuilt,
      commanderNames: row.commanderIds.map((id) => commanders.get(id)?.name ?? `Card ${id}`),
      cardCount: row.cardCount,
      bracket: row.bracket,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      path: row.isPublic ? deckPath(lead?.slug, row.code) : null,
    };
  });
}

/** The names and slugs of the commanders a list of decks names, by card id. */
async function commanderCards(db: AuthedClient, ids: number[]): Promise<Map<number, { name: string; slug: string }>> {
  const commanders = new Map<number, { name: string; slug: string }>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return commanders;
  const { data, error } = await db.from("cards").select("id, name, slug").in("id", unique);
  if (error) throw asAdminError(error, "admin.commanderCards");
  for (const card of data ?? []) commanders.set(card.id, { name: card.name, slug: card.slug });
  return commanders;
}

/** A public deck's page, under its lead commander's slug. */
const deckPath = (commanderSlug: string | undefined, code: string) =>
  `/decks/${encodeURIComponent(commanderSlug ?? "deck")}/${encodeURIComponent(code)}`;

/** One saved deck's cards, commanders first. One audit row per call, naming the deck and its owner. */
export async function getAdminDeckCards(db: AuthedClient, deckId: string): Promise<AdminDeckCard[]> {
  const { data, error } = await db.rpc("admin_deck_cards", { p_deck_id: deckId });
  if (error) throw asAdminError(error, "admin.getDeckCards");
  const rows = (Array.isArray(data) ? data : []) as unknown as Omit<AdminDeckCard, "card">[];
  const byId = await fetchCardsById(
    db,
    rows.map((row) => row.cardId),
  );
  return rows.map((row) => {
    const card = byId.get(row.cardId);
    return { ...row, card: card ? toCardSummary(card) : null };
  });
}

/**
 * One account's collection totals and import history, for the user page's Collection tab. One audit row per call.
 * The entries themselves come a page at a time (`listAdminUserCollection`).
 */
export async function getAdminUserCollection(db: AuthedClient, userId: string): Promise<AdminUserCollection> {
  const { data, error } = await db.rpc("admin_user_collection", { p_user_id: userId });
  if (error) throw asAdminError(error, "admin.getUserCollection");
  return data as unknown as AdminUserCollection;
}

/**
 * One account's collection, a page at a time: every entry, or those whose card name contains the search. The search is
 * normalized the way `cards.name_normalized` is built, so "Seance" finds "Séance". One audit row per call, holding the
 * search's length, never its text.
 */
export async function listAdminUserCollection(
  db: AuthedClient,
  userId: string,
  input: SearchAdminCollectionInput,
): Promise<AdminCollectionItemPage> {
  const { data, error } = await db.rpc("admin_user_collection_items", {
    p_user_id: userId,
    p_search: normalizeName(input.search),
    p_offset: input.offset,
    p_limit: input.limit,
    p_sort: input.sort,
    p_ascending: input.ascending,
  });
  if (error) throw asAdminError(error, "admin.listUserCollection");
  return data as unknown as AdminCollectionItemPage;
}

export async function listAdminFeedbackReports(db: AuthedClient, input: ListAdminFeedbackReportsInput): Promise<AdminFeedbackReportPage> {
  const { data, error } = await db.rpc("admin_list_feedback_reports", {
    p_open_only: input.openOnly,
    p_offset: input.offset,
    p_limit: input.limit,
  });
  if (error) throw asAdminError(error, "admin.listFeedbackReports");
  const rows = data ?? [];
  const replies = await feedbackReplies(
    db,
    rows.map((row) => Number(row.id)),
  );
  return {
    reports: rows.map((row) => ({
      id: Number(row.id),
      message: row.message,
      pagePath: row.page_path,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
      replies: replies.get(Number(row.id)) ?? [],
    })),
    total: rows[0] ? Number(rows[0].total_count) : 0,
    replyEnabled: emailConfigured(),
  };
}

/**
 * The replies to a page of reports, by report. A failed read leaves them out rather than failing the list: a preview
 * deploy runs against main's schema, which may not have replies yet.
 */
async function feedbackReplies(db: AuthedClient, reportIds: number[]): Promise<Map<number, AdminFeedbackReply[]>> {
  const byReport = new Map<number, AdminFeedbackReply[]>();
  if (reportIds.length === 0) return byReport;
  const { data, error } = await db.rpc("admin_feedback_report_replies", { p_report_ids: reportIds });
  if (error) {
    logError({ area: "admin.feedbackReplies", error, level: "warning" });
    return byReport;
  }
  for (const row of data ?? []) {
    const reply: AdminFeedbackReply = {
      id: Number(row.id),
      message: row.message,
      status: row.status as AdminFeedbackReply["status"],
      failure: row.failure,
      createdAt: row.created_at,
    };
    const list = byReport.get(Number(row.report_id));
    if (list) list.push(reply);
    else byReport.set(Number(row.report_id), [reply]);
  }
  return byReport;
}

export async function setAdminFeedbackReportResolved(db: AuthedClient, id: number, resolved: boolean): Promise<void> {
  const { error } = await db.rpc("admin_set_feedback_report_resolved", { p_id: id, p_resolved: resolved });
  if (error) throw asAdminError(error, "admin.setFeedbackReportResolved");
}

export async function listAdminErrorTickets(db: AuthedClient, input: ListAdminErrorTicketsInput): Promise<AdminErrorTicketPage> {
  const { data, error } = await db.rpc("admin_list_error_tickets", {
    p_open_only: input.openOnly,
    ...(input.level ? { p_level: input.level } : {}),
    ...(input.source ? { p_source: input.source } : {}),
    ...(input.area ? { p_area: input.area } : {}),
    p_muted: input.muted,
    // Only when it isn't the default, so a database without the parameter still lists players' tickets.
    ...(input.origin !== "visitor" ? { p_origin: input.origin } : {}),
    p_sort: input.sort,
    p_offset: input.offset,
    p_limit: input.limit,
  });
  if (error) throw asAdminError(error, "admin.listErrorTickets");
  const rows = data ?? [];
  return {
    tickets: rows.map((row) => ({
      id: Number(row.id),
      level: row.level as AdminErrorTicket["level"],
      source: row.source as AdminErrorTicket["source"],
      area: row.area,
      code: row.code,
      message: row.message,
      pagePath: row.page_path,
      occurrences: row.occurrences,
      // Missing from a database without the migration, as null for a warning.
      lastHour: (row.last_hour as number | null | undefined) ?? null,
      accounts: row.accounts,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      recurrenceOf: row.recurrence_of === null ? null : Number(row.recurrence_of),
      resolvedAt: row.resolved_at,
      muted: row.muted,
      origin: row.origin === "own" ? "own" : "visitor",
    })),
    total: rows[0] ? Number(rows[0].total_count) : 0,
  };
}

export async function getAdminErrorTicketEvents(db: AuthedClient, ticketId: number): Promise<AdminErrorEvent[]> {
  const { data, error } = await db.rpc("admin_error_ticket_events", { p_ticket_id: ticketId });
  if (error) throw asAdminError(error, "admin.getErrorTicketEvents");
  return (data ?? []).map((row) => ({
    id: Number(row.id),
    occurredAt: row.occurred_at,
    userId: row.user_id,
    pagePath: row.page_path,
    message: row.message,
    detail:
      typeof row.detail === "object" && row.detail !== null && !Array.isArray(row.detail) ? (row.detail as Record<string, unknown>) : {},
  }));
}

export async function setAdminErrorTicketResolved(db: AuthedClient, id: number, resolved: boolean): Promise<void> {
  const { error } = await db.rpc("admin_set_error_ticket_resolved", { p_id: id, p_resolved: resolved });
  if (error) throw asAdminError(error, "admin.setErrorTicketResolved");
}

/** Resolves the open tickets among `ids` at once, one audit row each. Returns how many it resolved. */
export async function resolveAdminErrorTickets(db: AuthedClient, ids: number[]): Promise<number> {
  const { data, error } = await db.rpc("admin_resolve_error_tickets", { p_ids: ids });
  if (error) throw asAdminError(error, "admin.resolveErrorTickets");
  return data;
}

/** The areas with open tickets and the mutes, for the error screen's filter and its Muted panel. */
export async function getAdminErrorTriage(db: AuthedClient): Promise<AdminErrorTriage> {
  const [areas, mutes] = await Promise.all([db.rpc("admin_error_areas"), db.rpc("admin_list_error_mutes")]);
  if (areas.error) throw asAdminError(areas.error, "admin.listErrorAreas");
  if (mutes.error) throw asAdminError(mutes.error, "admin.listErrorMutes");
  return {
    areas: (areas.data ?? []).map((row) => ({ area: row.area, openCount: row.open_count, muted: row.muted })),
    mutes: (mutes.data ?? []).map((row) => ({
      id: Number(row.id),
      area: row.area,
      code: row.code,
      createdAt: row.created_at,
      createdByEmail: row.created_by_email,
      openCount: row.open_count,
    })),
  };
}

/** Mutes an area, or one code in it (`admin.error_mute`). Already muted, nothing changes. */
export async function muteAdminErrors(db: AuthedClient, area: string, code: string | undefined): Promise<void> {
  const { error } = await db.rpc("admin_mute_errors", { p_area: area, ...(code ? { p_code: code } : {}) });
  if (error) throw asAdminError(error, "admin.muteErrors");
}

/** Lifts a mute (`admin.error_unmute`). */
export async function unmuteAdminErrors(db: AuthedClient, id: number): Promise<void> {
  const { error } = await db.rpc("admin_unmute_errors", { p_id: id });
  if (error) throw asAdminError(error, "admin.unmuteErrors");
}

/** A page of the audit log, newest first, keyed by id so "More" never repeats or skips a row. */
export async function listAdminAuditLog(db: AuthedClient, input: ListAdminAuditLogInput): Promise<AdminAuditPage> {
  const { data, error } = await db.rpc("admin_list_audit_log", {
    ...(input.action ? { p_action: input.action } : {}),
    ...(input.userId ? { p_user_id: input.userId } : {}),
    ...(input.before ? { p_before_id: input.before } : {}),
    p_limit: input.limit,
  });
  if (error) throw asAdminError(error, "admin.listAuditLog");
  const rows = data ?? [];
  return {
    entries: rows.map((row) => ({
      id: Number(row.id),
      createdAt: row.created_at,
      action: row.action,
      actor: row.actor,
      actorEmail: row.actor_email,
      targetUser: row.target_user,
      targetEmail: row.target_email,
      payload: isRecord(row.payload) ? row.payload : {},
    })),
    nextBefore: rows.length === input.limit ? Number(rows[rows.length - 1]!.id) : null,
  };
}

// ---------------------------------------------------------------------------
// Saved decks: every player's, and moderation
// ---------------------------------------------------------------------------

/**
 * A page of saved decks. Public ones by default; a page asked for private or all of them writes one audit row in the
 * database, as opening an account's decks does.
 */
export async function listAdminDecks(db: AuthedClient, input: ListAdminDecksInput): Promise<AdminDeckPage> {
  const { data, error } = await db.rpc("admin_list_decks", {
    ...(input.search ? { p_search: input.search } : {}),
    p_visibility: input.visibility,
    p_sort: input.sort,
    p_ascending: input.ascending,
    p_offset: input.offset,
    p_limit: input.limit,
  });
  if (error) throw asAdminError(error, "admin.listDecks");
  const rows = data ?? [];
  const ids = rows.flatMap((row) => [row.commander_1, row.commander_2]).filter((id): id is number => id !== null);
  const commanders = await commanderCards(db, ids);
  const decks = rows.map((row) => {
    const commanderIds = [row.commander_1, row.commander_2].filter((id): id is number => id !== null);
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      userId: row.user_id,
      ownerEmail: row.owner_email,
      ownerName: row.owner_name,
      commanderNames: commanderIds.map((id) => commanders.get(id)?.name ?? `Card ${id}`),
      cardCount: row.card_count,
      bracket: row.bracket,
      isPublic: row.is_public,
      isBuilt: row.is_built,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      path: row.is_public ? deckPath(commanders.get(commanderIds[0] ?? -1)?.slug, row.code) : null,
    };
  });
  return { decks, total: Number(rows[0]?.total_count ?? 0) };
}

/** Makes a deck private (`admin.deck_hide`). Already private, nothing changes. */
export async function hideAdminDeck(db: AuthedClient, deckId: string): Promise<void> {
  const { error } = await db.rpc("admin_hide_deck", { p_deck_id: deckId });
  if (error) throw asAdminError(error, "admin.hideDeck");
}

/** Renames a deck (`admin.deck_rename`, with the old name). Returns the name as stored. */
export async function renameAdminDeck(db: AuthedClient, deckId: string, name: string): Promise<string> {
  const { data, error } = await db.rpc("admin_rename_deck", { p_deck_id: deckId, p_name: name });
  if (error) throw asAdminError(error, "admin.renameDeck");
  return data;
}

// ---------------------------------------------------------------------------
// Crawl runs, for the worker's timeline
// ---------------------------------------------------------------------------

/** The crawls' runs over the last days, newest first. Sources that were given up are left out. */
export async function listAdminCrawlRuns(db: AuthedClient, days: number): Promise<AdminCrawlRun[]> {
  const { data, error } = await db.rpc("admin_crawl_runs", { p_days: days });
  if (error) throw asAdminError(error, "admin.listCrawlRuns");
  return (data as unknown as AdminCrawlRun[]).filter((run) => ADMIN_CRAWL_SOURCES.includes(run.source));
}

// ---------------------------------------------------------------------------
// Trends
// ---------------------------------------------------------------------------

/** The site's numbers day by day over the window, and its funnel. `mode` narrows the suggestion counts to one list. */
export async function getAdminTrends(db: AuthedClient, input: GetAdminTrendsInput): Promise<AdminTrends> {
  const { data, error } = await db.rpc("admin_daily_trends", { p_days: input.days, ...(input.mode ? { p_mode: input.mode } : {}) });
  if (error) throw asAdminError(error, "admin.getTrends");
  return data as unknown as AdminTrends;
}

// ---------------------------------------------------------------------------
// Collection to deck
// ---------------------------------------------------------------------------

/** Sessions per step per day over the window, and the return figures over the longest one. */
export async function getAdminStepCounts(db: AuthedClient, input: GetAdminStepsInput): Promise<AdminStepCounts> {
  const { data, error } = await db.rpc("admin_step_counts", { p_days: input.days });
  if (error) throw asAdminError(error, "admin.getStepCounts");
  return data as unknown as AdminStepCounts;
}

/** Sessions that followed a store link, per part of the site, store and day over the window. */
export async function getAdminBuyCounts(db: AuthedClient, input: GetAdminStepsInput): Promise<AdminBuyCounts> {
  const { data, error } = await db.rpc("admin_buy_counts", { p_days: input.days });
  if (error) throw asAdminError(error, "admin.getBuyCounts");
  return data as unknown as AdminBuyCounts;
}

/** Deck builders and returning ones per week, oldest first, the running week last. */
export async function getAdminWeeklyBuilders(db: AuthedClient): Promise<AdminBuilderWeek[]> {
  const { data, error } = await db.rpc("admin_weekly_builders");
  if (error) throw asAdminError(error, "admin.getWeeklyBuilders");
  return data as unknown as AdminBuilderWeek[];
}

// ---------------------------------------------------------------------------
// Service health
// ---------------------------------------------------------------------------

/** The database's half of the Health screen: the index as the worker last saw it, the queue, fallbacks, latency. */
export async function getAdminServiceHealth(db: AuthedClient, hours: number): Promise<Omit<AdminServiceHealth, "searchApi">> {
  const { data, error } = await db.rpc("admin_service_health", { p_hours: hours });
  if (error) throw asAdminError(error, "admin.getServiceHealth");
  const health = data as unknown as Omit<AdminServiceHealth, "searchApi">;
  // A database without the migration sends no gaveUp.
  return { ...health, latency: health.latency.map((r) => ({ ...r, gaveUp: (r.gaveUp as number | undefined) ?? 0 })) };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Every setting the Settings screen edits, with its value and when its row last changed. */
export async function getAdminSettings(db: AuthedClient): Promise<AdminSetting[]> {
  const { data, error } = await db.rpc("admin_get_settings");
  if (error) throw asAdminError(error, "admin.getSettings");
  return data as unknown as AdminSetting[];
}

/** Saves one setting, refused when it changed since `expected` was read. Returns its row's new updated_at. */
export async function setAdminSetting(db: AuthedClient, input: UpdateAdminSettingInput): Promise<string> {
  const { data, error } = await db.rpc("admin_set_config", { p_key: input.key, p_value: input.value, p_expected: input.expected });
  if (error) throw asAdminError(error, "admin.setSetting");
  return data;
}

// ---------------------------------------------------------------------------
// Report → error tickets
// ---------------------------------------------------------------------------

/** The error tickets around one feedback report, newest event first. */
export async function getAdminReportErrorTickets(db: AuthedClient, reportId: number): Promise<AdminReportErrorTicket[]> {
  const { data, error } = await db.rpc("admin_report_error_tickets", { p_report_id: reportId });
  if (error) throw asAdminError(error, "admin.getReportErrorTickets");
  return data as unknown as AdminReportErrorTicket[];
}

// ---------------------------------------------------------------------------
// Game Changers (T141)
// ---------------------------------------------------------------------------

/** Where the Game Changer screen's failures are filed (/admin/errors). */
export const GAME_CHANGERS_AREA = "admin.gameChangers";

/** `admin_game_changers()` as the database returns it. */
interface GameChangerRows {
  categories: AdminGameChangerCategory[];
  cards: {
    card_id: number;
    category_key: string;
    source_url: string | null;
    updated_at: string;
    updated_by_email: string | null;
    scryfall_game_changer: boolean;
  }[];
  scryfall_only: number[];
}

/**
 * Our Game Changer list with each card's summary (for its image), and the cards Scryfall flags that it leaves out. A
 * card the catalog has since removed drops out of both: there is no image to show and no deck can hold it.
 */
export async function getAdminGameChangers(db: AuthedClient): Promise<AdminGameChangerList> {
  const { data, error } = await db.rpc("admin_game_changers");
  if (error) throw asAdminError(error, GAME_CHANGERS_AREA);
  const rows = data as unknown as GameChangerRows;
  const byId = await fetchCardsById(db, [...rows.cards.map((c) => c.card_id), ...rows.scryfall_only]);
  const summary = (id: number) => {
    const row = byId.get(id);
    return row ? toCardSummary(row) : null;
  };
  return {
    categories: rows.categories,
    cards: rows.cards.flatMap((c) => {
      const card = summary(c.card_id);
      return card
        ? [
            {
              card,
              categoryKey: c.category_key,
              sourceUrl: c.source_url,
              updatedAt: c.updated_at,
              updatedByEmail: c.updated_by_email,
              scryfallGameChanger: c.scryfall_game_changer,
            },
          ]
        : [];
    }),
    scryfallOnly: rows.scryfall_only.flatMap((id) => summary(id) ?? []),
  };
}

/**
 * Adds, recategorises or removes one card. The database writes the list, the audit row and `cards.game_changer` in one
 * transaction. This instance's bracket card lists are dropped so its next request reads the change; other instances
 * read it within the minute their cache lasts.
 */
export async function setAdminGameChanger(db: AuthedClient, input: SetAdminGameChangerInput): Promise<boolean> {
  const { data, error } = await db.rpc("admin_set_game_changer", {
    p_card_id: input.cardId,
    ...(input.category ? { p_category: input.category } : {}),
  });
  if (error) throw asAdminError(error, GAME_CHANGERS_AREA);
  forgetBracketCards();
  return data;
}

// ---------------------------------------------------------------------------
// Site alert
// ---------------------------------------------------------------------------

/** Where the site alert's admin failures are filed (/admin/errors). */
export const SITE_ALERT_AREA = "admin.siteAlert";

/** The alert as stored now (null for none), past the pages' cache; a failed read throws rather than showing none. */
export async function getAdminSiteAlert(db: AuthedClient): Promise<SiteAlert | null> {
  const { data, error } = await db.rpc("get_public_config", { p_key: "site_alert" });
  if (error) throw asAdminError(error, SITE_ALERT_AREA);
  return parseSiteAlert(data);
}

/** Sets the site alert, or (an empty text) clears it; the database writes the audit row. Answers with what is stored. */
export async function setAdminSiteAlert(db: AuthedClient, input: SetAdminSiteAlertInput): Promise<SiteAlert | null> {
  const { data, error } = await db.rpc("admin_set_site_alert", { p_level: input.level, p_text: input.text });
  if (error) throw asAdminError(error, SITE_ALERT_AREA);
  return parseSiteAlert(data);
}
