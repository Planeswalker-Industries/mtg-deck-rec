import type { CrawlClaim } from "@mtg/core/crawl";
import type { BuildMode, BuildScorer } from "@mtg/core/scoring";
import type { WorkerScheduleFacts } from "@mtg/core/worker";
import type { TicketBoard } from "@mtg/core/tickets";
import type { ErrorOrigin } from "@mtg/core/errors";
import type { AffiliateStore, CardSummary, PlayerStep } from "@mtg/core/contract";
import type { BuyPlacement } from "@mtg/core/shop";
/**
 * The admin area's own view model. It is deliberately not part of the frozen frontend/backend contract in
 * `@mtg/core/contract`: nothing public depends on these shapes, and the admin UI should be free to change without a
 * contract version bump.
 */
export interface AdminUser {
  id: string;
  email: string | null;
  displayName: string | null;
  isAdmin: boolean;
  adminNote: string | null;
  adminSince: string | null;
  createdAt: string;
  /** Latest of sign-in, session activity, journey start and deck save (`account_last_seen_at`). */
  lastSeenAt: string | null;
  emailConfirmedAt: string | null;
  /** Derived from banned_until, so the toggle in the UI is a plain boolean and the date stays for display. */
  banned: boolean;
  bannedUntil: string | null;
  deckCount: number;
  privateDeckCount: number;
  /** Collection entries: one per printing, finish, condition and language. */
  collectionCount: number;
  /** Copies in the collection: each entry times its quantity. */
  copiesOwned: number;
  collectionShared: boolean;
  /** The last import the account confirmed. */
  lastImportAt: string | null;
  /** Journeys the account started in the deck tool, from a pasted deck or a commander's build. */
  journeyCount: number;
  journeysPasted: number;
  journeysBuilt: number;
  /** Suggestions the account took or passed on, one per card (T135); a build's cards are not counted. */
  cardsJudged: number;
  /** Errors kept with the account signed in: a floor, since old events are dropped. */
  errorCount: number;
}

export interface AdminUserPage {
  users: AdminUser[];
  total: number;
}

/** What `admin_list_users` will order by. Anything else falls back to the newest accounts first. */
export const ADMIN_USER_SORTS = [
  "created_at",
  "last_seen_at",
  "admin_since",
  "email",
  "display_name",
  "email_confirmed_at",
  "last_import_at",
  "deck_count",
  "private_deck_count",
  "collection_count",
  "copies_owned",
  "collection_shared",
  "journey_count",
  "journeys_pasted",
  "journeys_built",
  "cards_judged",
  "error_count",
] as const;

export type AdminUserSort = (typeof ADMIN_USER_SORTS)[number];

/**
 * Field limits, kept here rather than beside the schemas so the admin UI can show them without pulling zod into the
 * browser bundle. They mirror what the database functions enforce.
 */
export const MAX_DISPLAY_NAME_CHARS = 60;
export const MAX_ADMIN_NOTE_CHARS = 200;
export const ADMIN_PER_PAGE_MAX = 200;

/** Decks listed on one account's Decks part, all on one page. Far above any real account; `admin_user_decks` caps here. */
export const MAX_ADMIN_USER_DECKS = 500;

/** One saved deck on an account's Decks part: public or private, because the admin is there to fix a problem. */
export interface AdminUserDeck {
  id: string;
  code: string;
  name: string;
  isPublic: boolean;
  isBuilt: boolean;
  /** Resolved on the server from the deck's commander ids; empty for a deck saved without one. */
  commanderNames: string[];
  cardCount: number;
  bracket: number | null;
  createdAt: string;
  updatedAt: string;
  /** The deck's public page. Null for a private deck: its page answers 404 to everyone but its owner. */
  path: string | null;
}

export interface AdminDeckCard {
  cardId: number;
  name: string;
  section: "commander" | "main";
  quantity: number;
  /** Null for a card the catalog has since removed: its name still shows. */
  card: CardSummary | null;
}

/** Imports listed on one account's Collection tab, newest first. `admin_user_collection` caps here. */
export const MAX_ADMIN_USER_IMPORTS = 50;

/** Entries on one page of a collection. `admin_user_collection_items` clamps here. */
export const ADMIN_COLLECTION_PAGE = 50;

/** A collection search is part of a card name; longer than this is no card's name. */
export const MAX_COLLECTION_SEARCH_CHARS = 150;

export interface AdminCollectionImport {
  id: number;
  sourceApp: "manabox" | "moxfield" | "tcgplayer" | "generic_csv" | "generic_json" | "text";
  mode: "replace" | "merge";
  /** `open` until the player confirms the import; an open one hours old was abandoned. */
  status: "open" | "committed";
  rowsTotal: number;
  createdAt: string;
  committedAt: string | null;
}

/** One account's collection as its Collection tab shows it: totals and import history, never the entries. */
export interface AdminUserCollection {
  entries: number;
  distinctCards: number;
  totalQuantity: number;
  /** Quantity times each entry's printing price for its finish; unpriced entries add nothing. */
  valueUsd: number;
  unpricedEntries: number;
  /** When prices were last checked (`prices_checked_at()`); null before the first catalog sync. */
  pricesAsOf: string | null;
  shared: boolean;
  imports: AdminCollectionImport[];
}

/** What `admin_user_collection_items` will order by. */
export const ADMIN_COLLECTION_SORTS = ["name", "set", "quantity", "price", "value", "updated"] as const;
export type AdminCollectionSort = (typeof ADMIN_COLLECTION_SORTS)[number];

export interface AdminCollectionItem {
  cardId: number;
  cardName: string;
  /** The card's page: `/card/<slug>`. */
  slug: string;
  /** Null for an entry matched by name alone, with no printing. */
  setCode: string | null;
  collectorNumber: string | null;
  finish: "nonfoil" | "foil" | "etched";
  condition: string;
  lang: string;
  quantity: number;
  /** One copy at this entry's finish; null for an entry with no printing or no price. */
  priceUsd: number | null;
  updatedAt: string;
}

export interface AdminCollectionItemPage {
  total: number;
  rows: AdminCollectionItem[];
}

/** A deck search is an id or a commander name; longer than this is not either of those. */
export const MAX_ADMIN_SEARCH_CHARS = 80;

/** A Tagger tag as the kill-switch page shows it. */
export interface AdminTag {
  id: string;
  slug: string;
  label: string;
  description: string | null;
  /** Cards tagged with this tag or any tag beneath it. */
  cardCount: number;
  /** 0..1; broad tags score low. */
  idf: number;
  /** Whether it feeds "does the same job", so switching it off changes recommendations. */
  isFunctional: boolean;
  disabled: boolean;
  disabledReason: string | null;
  disabledByEmail: string | null;
  disabledAt: string | null;
}

export interface AdminTagPage {
  tags: AdminTag[];
  total: number;
}

/** What `admin_list_tags` will order by. Anything else falls back to the most-used tags first. */
export const ADMIN_TAG_SORTS = ["card_count", "label", "slug", "idf", "disabled_at"] as const;

export type AdminTagSort = (typeof ADMIN_TAG_SORTS)[number];

/** Mirrors the limit `admin_set_tag_disabled` enforces. */
export const MAX_TAG_REASON_CHARS = 200;

/** The lists the accept rate covers (T065), as `rec_events.mode` holds them. */
export const ADMIN_REC_MODES = ["add", "cut", "swap", "build"] as const;
export type AdminRecMode = (typeof ADMIN_REC_MODES)[number];

/** Lists recorded as shown with no decision on their cards: a build's cards are the app's picks (T135). */
export const ADMIN_SHOWN_ONLY_MODES: readonly AdminRecMode[] = ["build"];

/** The windows the accept-rate page offers, in days. */
export const ADMIN_ACCEPT_RATE_DAYS = [7, 30, 90] as const;

/** One place in one kind of list: how often it was shown, taken and passed on (`admin_rec_accept_rates`). */
export interface AdminAcceptRate {
  /** `<mode>:<position>`. */
  id: string;
  mode: AdminRecMode;
  /** 0 first. */
  position: number;
  shown: number;
  accepted: number;
  declined: number;
  /** accepted / shown; null when nothing was shown there, or for a list with no decisions (`ADMIN_SHOWN_ONLY_MODES`). */
  acceptRate: number | null;
}

/** One run of a worker job, as the sync status page shows it. */
export interface AdminSyncRun {
  id: number;
  job: AdminSyncJob;
  status: AdminSyncStatus;
  sourceUri: string | null;
  sourceUpdatedAt: string | null;
  workerId: string;
  startedAt: string;
  heartbeatAt: string;
  finishedAt: string | null;
  rowsRead: number;
  rowsChanged: number;
  /** The counts the next run's sanity gate compares against. Shape varies by job. */
  metrics: Record<string, unknown> | null;
  error: string | null;
}

export interface AdminSyncRunPage {
  runs: AdminSyncRun[];
  total: number;
}

/** The `sync_job` and `sync_status` enums, for the filters. Kept in step with the database by the typecheck in admin.ts. */
export const ADMIN_SYNC_JOBS = [
  "scryfall_catalog",
  "scryfall_printings",
  "oracle_tags",
  "corpus_aggregate",
  "archidekt_crawl",
  "precon_import",
  "vote_aggregate",
  "edhrec_stats",
  "spellbook_combos",
  "mtgjson_precons",
  "corpus_collate",
  "edhrec_pages",
  "precompute_commanders",
  "precompute_baseline",
  "precompute_scores",
  "precompute_substitutes",
  "precompute_roles",
  "precompute_combos",
  "precompute_pairs",
  "precompute_global_pairs",
  "topdeck_entries",
  "precompute_ease",
  "precompute_grade",
  "manapool_prices",
  "cardkingdom_prices",
] as const;

/**
 * Jobs nothing runs any more: kept in the history filter, left out of the "latest run of each job" lines so a
 * years-old run doesn't read as current. The crawl reports in its own table, precons and votes were never scheduled,
 * and EDHREC moved to edhrec_pages.
 */
export const ADMIN_RETIRED_SYNC_JOBS: ReadonlySet<AdminSyncJob> = new Set([
  "archidekt_crawl",
  "precon_import",
  "vote_aggregate",
  "edhrec_stats",
]);

export const ADMIN_SYNC_STATUSES = ["running", "succeeded", "skipped_unchanged", "failed", "failed_sanity", "abandoned"] as const;

export type AdminSyncJob = (typeof ADMIN_SYNC_JOBS)[number];
export type AdminSyncStatus = (typeof ADMIN_SYNC_STATUSES)[number];

/** A count with how many of it are new: "+N today · +N this week" on the admin Overview. */
export interface AdminWindowedCount {
  total: number;
  /** Created in the last 24 hours. */
  last24h: number;
  /** Created in the last 7 days. */
  last7d: number;
}

/** The site's numbers on the admin Overview, counted live on every load (`admin_site_stats`). */
export interface AdminSiteStats {
  users: AdminWindowedCount;
  decks: AdminWindowedCount & { public: number };
  /** Accounts with at least one collection entry. */
  collections: number;
  importsLast7d: number;
  /** Deck tool journeys started, signed in or not, with how they started. */
  journeys: AdminWindowedCount & { paste: number; build: number; signedIn: number };
  openReports: number;
  openErrors: number;
}

/**
 * The crawled deck corpus, for the Deck sources screen, /admin/crawls.
 *
 * These are third-party decklists. They are aggregate-only everywhere else in the app and reachable here solely by a
 * platform admin, through security-definer functions that check `auth.uid()` themselves — `corpus` stays off
 * PostgREST's exposed schema list. See the hard constraints in CLAUDE.md.
 */
export interface AdminCrawlSource {
  source: string;
  decks: number;
  lastFetchedAt: string | null;
  disabled: boolean;
  disabledReason: string | null;
  probeOkAt: string | null;
  /** Non-null while a run holds the claim. */
  runningRunId: number | null;
  claimedAt: string | null;
  /** Whether that run is alive (`held`) or its crawler died (`stale`). */
  claim: CrawlClaim;
  lastRun: {
    id: number;
    state: string;
    startedAt: string;
    finishedAt: string | null;
    decksWritten: number;
    error: string | null;
    /** When the run last reported progress (after its claim, every minute and after every commander); null before the first. */
    progressAt: string | null;
    commandersVisited: number;
    /** How many times the source answered 429 during the run. */
    throttles: number;
    /** Decks whose page no longer parsed, skipped one by one; above zero is worth a look. */
    skippedMalformed: number;
  } | null;
}

/** The crawl sources the admin area shows and runs. `crawl.state` may hold rows for sources that were given up. */
export const ADMIN_CRAWL_SOURCES: readonly string[] = ["archidekt"];

/** The worker timeline's windows, in days, and the longest one (`admin_crawl_runs` clamps there). */
export const ADMIN_TIMELINE_DAYS = [1, 7, 30] as const;
export const ADMIN_TIMELINE_MAX_DAYS = 30;

/** One crawl run on the worker's timeline (`admin_crawl_runs`). */
export interface AdminCrawlRun {
  id: number;
  source: string;
  state: string;
  startedAt: string;
  finishedAt: string | null;
  decksWritten: number;
  commandersVisited: number;
  error: string | null;
}

export interface AdminCrawledDeck {
  id: number;
  source: string;
  sourceDeckId: string;
  /** Resolved in the database: the stored oracle ids mean nothing on screen. */
  commanderNames: string[];
  deckSize: number;
  /** Keys in the cards object, so lower than deckSize wherever a deck runs basics. */
  distinctCards: number;
  listedUpdatedAt: string;
  lastUpdatedAt: string;
  fetchedAt: string;
  contentHash: string;
}

export interface AdminCrawledDeckPage {
  decks: AdminCrawledDeck[];
  /** Whether the list goes on past this page: counting half a million decks takes longer than a request may. */
  hasMore: boolean;
}

export interface AdminCrawledDeckCard {
  oracleId: string;
  /** Null when the catalog has no card for this oracle id — worth seeing rather than hiding. */
  name: string | null;
  typeLine: string | null;
  quantity: number;
}

/**
 * Feedback reports, for /admin/reports (T077). The sender is left out on purpose: admins read what was said and where,
 * not who said it (owner, 2026-11-16).
 */
export interface AdminFeedbackReport {
  id: number;
  message: string;
  /** The site path the report was sent from. */
  pagePath: string;
  createdAt: string;
  /** Null while the report is open. */
  resolvedAt: string | null;
  /** Replies emailed to the sender, oldest first. */
  replies: AdminFeedbackReply[];
}

/**
 * A reply an admin sent to a report's sender, by email to the address on their account. The address itself never
 * reaches the admin: the server looks it up and hands it to the mail service.
 */
export interface AdminFeedbackReply {
  id: number;
  message: string;
  /** 'sending' only if the server stopped between recording the reply and hearing back from the mail service. */
  status: "sending" | "sent" | "failed";
  /** Why it wasn't sent, when it wasn't. */
  failure: string | null;
  createdAt: string;
}

export interface AdminFeedbackReportPage {
  reports: AdminFeedbackReport[];
  total: number;
  /** Whether this deployment can send email, so Reply can be offered. */
  replyEnabled: boolean;
}

/**
 * Error tickets, for /admin/errors: one per kind of failure, with every time it happened (the newest kept). Unlike a
 * feedback report, an event names the account it happened to, by id only, so its data can be looked at; never by email.
 */
export interface AdminErrorTicket {
  id: number;
  level: "error" | "warning";
  /** Where it was caught: the server, or a visitor's browser (whose reports the server can't vouch for). */
  source: "server" | "client";
  /** What was running: 'collection.saveBatch', 'render:/deck/page'. */
  area: string;
  code: string | null;
  /** The newest occurrence's message. */
  message: string;
  /** The newest occurrence's page, when it had one. */
  pagePath: string | null;
  occurrences: number;
  /** Times in the last hour, at most `ADMIN_ERROR_EVENTS_KEPT`. Null for a warning, which isn't written each time. */
  lastHour: number | null;
  /** Signed-in accounts among the kept events: a floor, since older events are dropped. */
  accounts: number;
  firstSeenAt: string;
  lastSeenAt: string;
  /** The resolved ticket this failure came back after, if any. */
  recurrenceOf: number | null;
  /** Null while the ticket is open. */
  resolvedAt: string | null;
  /** Its area, or its area and code, is muted: it records but doesn't alert or count in the badge. */
  muted: boolean;
  /** Whose requests failed: players' ("visitor"), or our own scripts' and previews', which never alert or count. */
  origin: ErrorOrigin;
}

/**
 * The events a ticket keeps (`app_config.error_tickets.eventsPerTicket`), so the most times its last hour can count: a
 * count this high reads as "at least".
 */
export const ADMIN_ERROR_EVENTS_KEPT = 25;

export interface AdminErrorTicketPage {
  tickets: AdminErrorTicket[];
  total: number;
}

/** One time a ticket's failure happened, in full. */
export interface AdminErrorEvent {
  id: number;
  occurredAt: string;
  /** The account signed in at the time, or null. */
  userId: string | null;
  pagePath: string | null;
  message: string;
  /** The stack and causes (`error`), what the visitor saw (`shown`), `context`, `request` and `deployment`. */
  detail: Record<string, unknown>;
}

/** The worker's schedule and the asks waiting for it (`admin_worker_schedule`), for the admin Overview's Run now. */
export interface AdminWorkerSchedule extends WorkerScheduleFacts {
  /** Run-now asks the worker hasn't taken yet: a duty, or `crawl:<source>`. */
  waiting: { duty: string; requestedAt: string }[];
}

/** The sources of the crawled decks (the `crawl.decks` view): the crawler and TopDeck's tournament decks. */
export const ADMIN_CRAWLED_DECK_SOURCES = ["archidekt", "topdeck"] as const;
export type AdminCrawledDeckSource = (typeof ADMIN_CRAWLED_DECK_SOURCES)[number];

/**
 * The admin Overview's TopDeck panel (`admin_topdeck_overview`, T113): what the fetch holds, and whether recommendations
 * count its decks (`app_config.corpus.countTopdeckDecks`).
 */
export interface AdminTopdeckOverview {
  counted: boolean;
  /** Set when a refusal switched the fetch off; a person clears it. */
  disabledReason: string | null;
  tournaments: number;
  rawDecks: number;
  /** TopDeck decks that passed the corpus rule, and the commanders (or pairs) that lead them. */
  corpusDecks: number;
  commanders: number;
  /** Entries whose hosted list names a card the catalog can't place: kept as stored, read again after a catalog update. */
  unresolved: number;
  newestTournamentAt: string | null;
  lastRun: {
    id: number;
    status: string;
    startedAt: string;
    finishedAt: string | null;
    decksWritten: number;
    error: string | null;
  } | null;
}

/** Audit rows per "More": short lines, so a longer page than the inboxes'. */
export const ADMIN_AUDIT_PAGE = 50;

/** The audit log's kinds of action, by family: the filter on the Audit log screen. A trailing dot is a whole family. */
export const ADMIN_AUDIT_ACTIONS = [
  "admin.view_",
  "admin.search_user_collection",
  "admin.grant",
  "admin.revoke",
  "admin.ban",
  "admin.unban",
  "admin.display_name",
  "admin.delete_user",
  "admin.tag_",
  "admin.report_",
  "admin.error_",
  "admin.request_worker_run",
  "admin.topdeck_",
  "admin.source_enable",
  "admin.deck_",
  "admin.settings",
  "admin.game_changer_",
  "admin.site_alert_",
  "admin.",
  "account.",
  "crawl.",
  "topdeck.",
  "edhrec.",
  "share_import_source_disabled",
] as const;

/** One row of the audit log, with the accounts it names resolved to their addresses. */
export interface AdminAuditEntry {
  id: number;
  createdAt: string;
  action: string;
  actor: string | null;
  actorEmail: string | null;
  targetUser: string | null;
  targetEmail: string | null;
  payload: Record<string, unknown>;
}

/** A page of the log, newest first; `nextBefore` asks for the page after it, null at the end. */
export interface AdminAuditPage {
  entries: AdminAuditEntry[];
  nextBefore: number | null;
}

/** Decks per page on the Decks screen. */
export const ADMIN_DECK_PAGE = 50;

/** Which decks the Decks screen lists. A page that can hold private decks is an audited look. */
export const ADMIN_DECK_VISIBILITIES = ["all", "public", "private"] as const;
export type AdminDeckVisibility = (typeof ADMIN_DECK_VISIBILITIES)[number];
/** What `admin_list_decks` will order by. */
export const ADMIN_DECK_SORTS = ["updated_at", "created_at", "name", "owner_email", "card_count", "bracket", "is_built"] as const;
export type AdminDeckSort = (typeof ADMIN_DECK_SORTS)[number];

/** One saved deck on the Decks screen, with its owner. */
export interface AdminDeck {
  id: string;
  code: string;
  name: string;
  userId: string;
  ownerEmail: string | null;
  ownerName: string | null;
  commanderNames: string[];
  cardCount: number;
  bracket: number | null;
  isPublic: boolean;
  isBuilt: boolean;
  createdAt: string;
  updatedAt: string;
  /** The deck's public page. Null for a private deck: its page answers 404 to everyone but its owner. */
  path: string | null;
}

export interface AdminDeckPage {
  decks: AdminDeck[];
  total: number;
}

/** The trend windows the admin Overview offers, in days; the accept-rate page uses its own windows. */
export const ADMIN_TREND_DAYS = [30, 90] as const;
/** The longest trend window the server returns. */
export const ADMIN_TREND_MAX_DAYS = 90;

/** One UTC day of the site's numbers (`admin_daily_trends`). */
export interface AdminTrendDay {
  /** The UTC date, YYYY-MM-DD. */
  day: string;
  signups: number;
  journeys: number;
  listsShown: number;
  accepted: number;
  declined: number;
  decksSaved: number;
}

/** The daily series over a window, oldest first, and a funnel over the same window (each step counted on its own). */
export interface AdminTrends {
  days: number;
  /**
   * The UTC date the first suggestion event was recorded, whatever the window or the list; null before any. Absent from
   * a database without 20261226000800_admin_enable_source.sql.
   */
  recsSince?: string | null;
  series: AdminTrendDay[];
  funnel: { journeys: number; takers: number; saves: number };
}

/** One UTC day's sessions that reached a step, for one combination of its two flags. */
export interface AdminStepRow {
  /** The UTC date, YYYY-MM-DD. */
  day: string;
  step: PlayerStep;
  signedIn: boolean;
  fromDiscovery: boolean;
  sessions: number;
}

/** Accounts old enough to have had `afterDays`, and those last seen at least that long after. */
export interface AdminReturnCohort {
  afterDays: number;
  /** By a first collection import, a first saved deck, or both (dated by the later). */
  group: "imported" | "saved" | "both";
  cohort: number;
  returned: number;
}

/**
 * `admin_step_counts`: the sessions that reached each step from a collection to a saved deck, and who came back. The
 * steps are counted each on its own, so they are not one group followed through them.
 */
export interface AdminStepCounts {
  days: number;
  /** The first UTC date anything was counted; null before any. Absent as `AdminTrends.recsSince` is. */
  since?: string | null;
  /** Every UTC date of the window, oldest first: a day with no row counted nothing. */
  dates: string[];
  rows: AdminStepRow[];
  returns: {
    /** The window the return figures are over, whatever `days` is. */
    windowDays: number;
    /** Sessions: signed-out imports, and browser collections used on a later day. Within 7 days only. */
    signedOut: { imported: number; returned: number };
    signedIn: AdminReturnCohort[];
  };
}

export interface AdminBuyRow {
  /** UTC date. */
  day: string;
  placement: BuyPlacement;
  store: AffiliateStore;
  signedIn: boolean;
  sessions: number;
}

/**
 * `admin_buy_counts`: the sessions that followed a store link, by the part of the site it sat on and the store. A day,
 * part and store with no press has no row.
 */
export interface AdminBuyCounts {
  days: number;
  rows: AdminBuyRow[];
}

/** One UTC week of `admin_weekly_builders`: accounts that worked on a deck, and those who had on an earlier day. */
export interface AdminBuilderWeek {
  /** The week's Monday, YYYY-MM-DD. */
  week: string;
  builders: number;
  returning: number;
}

/** How the error list orders tickets: the most recently seen, the most occurrences, or the most in the last hour. */
export const ADMIN_ERROR_SORTS = ["last_seen", "occurrences", "last_hour"] as const;
export type AdminErrorSort = (typeof ADMIN_ERROR_SORTS)[number];
/** Whether the list shows muted tickets: leaves them out (the default), shows only them, or both. */
export const ADMIN_ERROR_MUTED = ["hide", "only", "all"] as const;
export type AdminErrorMuted = (typeof ADMIN_ERROR_MUTED)[number];
/** Whose tickets the list shows: players' (the default), our own scripts' and previews', or both. */
export const ADMIN_ERROR_ORIGINS = ["visitor", "own", "all"] as const;
export type AdminErrorOrigins = (typeof ADMIN_ERROR_ORIGINS)[number];
/** The most tickets one bulk resolve takes: the longest page the list returns. */
export const ADMIN_BULK_RESOLVE_MAX = 200;
/** An error area and a code as the error log writes them (`error_tickets` checks the same lengths). */
export const MAX_ERROR_AREA_CHARS = 120;
export const MAX_ERROR_CODE_CHARS = 60;

/** A muted area, or one code in an area. */
export interface AdminErrorMute {
  id: number;
  area: string;
  /** Null mutes the whole area. */
  code: string | null;
  createdAt: string;
  createdByEmail: string | null;
  /** Open tickets it matches now. */
  openCount: number;
}

/** An area with open tickets, for the filter: how many, and whether the whole area is muted. */
export interface AdminErrorArea {
  area: string;
  openCount: number;
  muted: boolean;
}

/** The error screen's filter choices and its mutes, in one read. */
export interface AdminErrorTriage {
  areas: AdminErrorArea[];
  mutes: AdminErrorMute[];
}

/** The windows the Health screen offers for latency, in hours. */
export const ADMIN_HEALTH_HOURS = [24, 168, 720] as const;

/** One recommendation route's latency over the window, from the hourly histogram. */
export interface AdminRouteLatency {
  route: string;
  /** Every try counts, so a request that was tried three times counts three times. */
  requests: number;
  /** Tries that failed, the last ones included. */
  failures: number;
  /** Last tries that failed: the player got an error. Tries recorded before this was counted read as retried. */
  gaveUp: number;
  /** The upper bound of the bucket the median falls in, in ms: "at most". The last bucket means "slower than that". */
  p50Ms: number;
  p95Ms: number;
}

/** The search index, the queue, the fallbacks to Postgres and recommendation latency (`admin_service_health`). */
export interface AdminServiceHealth {
  hours: number;
  /** What the worker last recorded; null before its first drain with this release. */
  index: {
    checkedAt: string;
    collections: Record<string, { target: string; documents: number | null }>;
    lastDrainAt: string | null;
    lastDrainJob: string | null;
    lastDrainWritten: number | null;
    lastDrainRemoved: number | null;
    lastRebuildAt: string | null;
  } | null;
  /** The source rows each collection is built from, for cards, tags and commanders. */
  catalog: { cards: number; tags: number; commanders: number };
  queue: { pending: number; oldest: string | null };
  /** Open `searchIndex.*` warning tickets of players': each is a read that fell back to Postgres. */
  fallbacks: { ticketId: number; area: string; occurrences: number; lastSeenAt: string }[];
  latencyBucketsMs: number[];
  latency: AdminRouteLatency[];
  /** The search API's readiness as this server saw it just now, and how long it took to answer. */
  searchApi: { configured: boolean; ok: boolean; ms: number | null };
}

/** An error ticket with an event near a feedback report: on its page, or from its sender. */
export interface AdminReportErrorTicket {
  ticketId: number;
  level: "error" | "warning";
  area: string;
  code: string | null;
  message: string;
  resolved: boolean;
  /** Its events in the report's window. */
  events: number;
  samePage: boolean;
  sameAccount: boolean;
  lastAt: string;
}

/**
 * The live settings the "How Build works" screen explains a build with. They hold the learned rankers'
 * weights, which are private (the repo is public): platform admins only, never cached.
 */
export interface AdminBuildExplainer {
  /** What scores each mode's nonland picks now, and what would without the card grade (`buildScorerOf`). */
  modes: Record<BuildMode, { scorer: BuildScorer; fallback: BuildScorer; gradeSwitchedOn: boolean }>;
  /** The fitted rows Build can score with; null for one that is missing or that the loader refuses. */
  rankers: { grade: AdminLearnedRanker | null; learned: AdminLearnedRanker | null };
  /** The hand-set blend (`weights.add`): what nonbasic lands are scored on, and the spells of a mode on the blend. */
  addWeights: Record<string, number>;
  /** The blend's `groupPriorDecks` (`AdminLearnedRanker`). */
  blendGroupPriorDecks: number | null;
  /** `scoring.build`, each list by colour count (0 to 5); `extraCombos` is the Combos step's cap, 0 (off) when unset. */
  build: {
    landCounts: number[];
    basicLandCounts: number[];
    qualityFloor: number;
    colourSourceCaps: (number | null)[];
    extraCombos: number;
    /** Whether a build under its bracket is changed until it lands on it. */
    reachBracket: boolean;
  };
  /** The price a value fill divides by for cards under it. */
  priceFloorUsd: number;
  corpus: { minDecks: number; fullDecks: number; shrinkAlpha: number; edhrecPriorCap: number };
  roleTargets: { label: string; target: number }[];
  /** The most cards each of the pool's two lists holds. */
  poolCards: number;
  /** Commander keys whose decks (with their EDHREC page) earn them their own pool, and all keys. */
  commanderLists: { own: number; all: number };
}

/** A fitted ranker's row, as "How Build works" draws it. */
export interface AdminLearnedRanker {
  version: number;
  features: string[];
  weights: number[];
  /** A card this many months old or younger is new; null for a v1 row, which has no such input. */
  newCardMonths: number | null;
  /**
   * Decks of weight on the colours' rate when play rates are read in the asked bracket's group (`bandMatchedRates`);
   * null when they are read over every deck.
   */
  groupPriorDecks: number | null;
}

/**
 * The Tickets screen's board (`@mtg/core/tickets`) and where it was read from: `develop` on GitHub (live within
 * GitHub's few-minute cache), or this deploy's copy (locally, and on Vercel when GitHub doesn't answer).
 */
export type AdminTicketBoard = TicketBoard & { source: "develop" | "deploy" };

/** One of Wizards' Game Changer categories (`game_changer_categories`), in its order. */
export interface AdminGameChangerCategory {
  key: string;
  name: string;
}

/** One card on our Game Changer list, as /admin/game-changers shows it. */
export interface AdminGameChanger {
  card: CardSummary;
  categoryKey: string;
  /** Where the membership came from (Wizards' announcement); null after an admin edit. */
  sourceUrl: string | null;
  updatedAt: string;
  updatedByEmail: string | null;
  /** Scryfall's own flag: false here is a card only our list counts. */
  scryfallGameChanger: boolean;
}

/** The Game Changer screen: the categories, our list, and the cards Scryfall flags that our list leaves out. */
export interface AdminGameChangerList {
  categories: AdminGameChangerCategory[];
  cards: AdminGameChanger[];
  scryfallOnly: CardSummary[];
}

/** A Game Changer category key, as `game_changer_categories.key` allows it. */
export const GAME_CHANGER_CATEGORY_KEY = /^[a-z_]+$/;
/** Longer than any category key; the database names the real ones. */
export const MAX_GAME_CHANGER_CATEGORY_CHARS = 60;
