import { MAX_DECK_NAME_CHARS, type InputSchema } from "@mtg/core/schemas";
import { SWITCHABLE_SOURCES, WORKER_REQUEST_DUTY, type SwitchableSource } from "@mtg/core/worker";
import { z } from "zod";
import { SITE_ALERT_MAX_CHARS } from "@/lib/constants";
import { SITE_ALERT_LEVELS, type SiteAlertLevel } from "@/lib/site-alert";
import { ADMIN_SETTING_KEYS, settingProblems, type AdminSettingKey, type Json } from "./settings";
import {
  ADMIN_COLLECTION_SORTS,
  ADMIN_DECK_SORTS,
  ADMIN_DECK_VISIBILITIES,
  ADMIN_TIMELINE_DAYS,
  ADMIN_TIMELINE_MAX_DAYS,
  type AdminCollectionSort,
  type AdminDeckSort,
  type AdminDeckVisibility,
  ADMIN_ACCEPT_RATE_DAYS,
  ADMIN_AUDIT_PAGE,
  ADMIN_COLLECTION_PAGE,
  ADMIN_CRAWLED_DECK_SOURCES,
  ADMIN_DECK_PAGE,
  ADMIN_HEALTH_HOURS,
  ADMIN_BULK_RESOLVE_MAX,
  ADMIN_ERROR_MUTED,
  ADMIN_ERROR_ORIGINS,
  ADMIN_ERROR_SORTS,
  MAX_ERROR_AREA_CHARS,
  MAX_ERROR_CODE_CHARS,
  type AdminErrorMuted,
  type AdminErrorOrigins,
  type AdminErrorSort,
  ADMIN_PER_PAGE_MAX,
  ADMIN_REC_MODES,
  ADMIN_SYNC_JOBS,
  ADMIN_SYNC_STATUSES,
  ADMIN_TAG_SORTS,
  ADMIN_TREND_DAYS,
  ADMIN_TREND_MAX_DAYS,
  ADMIN_USER_SORTS,
  GAME_CHANGER_CATEGORY_KEY,
  MAX_ADMIN_NOTE_CHARS,
  MAX_GAME_CHANGER_CATEGORY_CHARS,
  MAX_ADMIN_SEARCH_CHARS,
  MAX_COLLECTION_SEARCH_CHARS,
  MAX_DISPLAY_NAME_CHARS,
  MAX_TAG_REASON_CHARS,
  type AdminRecMode,
  type AdminSyncJob,
  type AdminSyncStatus,
  type AdminTagSort,
} from "./types";

/**
 * Validation for the admin API's inputs. Kept out of `@mtg/core/contract/schemas.ts` on purpose: that file is the
 * frozen frontend/backend contract, and the admin area is neither.
 */

const MAX_SEARCH_CHARS = 200;

const uuid = z.uuid({ error: "That isn't a user id." });

export interface ListAdminUsersInput {
  userId?: string;
  search?: string;
  adminsOnly: boolean;
  /** Only accounts whose ban is still in force. */
  bannedOnly?: boolean;
  sort: (typeof ADMIN_USER_SORTS)[number];
  ascending: boolean;
  offset: number;
  limit: number;
}

export const listAdminUsersInputSchema: InputSchema<ListAdminUsersInput> = z.object({
  userId: uuid.optional(),
  search: z.string().max(MAX_SEARCH_CHARS, "That search is too long.").optional(),
  adminsOnly: z.boolean().default(false),
  bannedOnly: z.boolean().optional(),
  sort: z.enum(ADMIN_USER_SORTS).default("created_at"),
  ascending: z.boolean().default(false),
  offset: z.int().min(0).max(100_000).default(0),
  limit: z.int().min(1).max(ADMIN_PER_PAGE_MAX).default(25),
});

export interface UpdateAdminUserInput {
  displayName?: string | null;
  isAdmin?: boolean;
  adminNote?: string | null;
  banned?: boolean;
}

/**
 * Every field is optional and applied only when present, so the UI can send one toggle without restating the rest
 * and two admins editing different fields cannot undo each other.
 */
export const updateAdminUserInputSchema: InputSchema<UpdateAdminUserInput> = z
  .object({
    displayName: z
      .string()
      .max(MAX_DISPLAY_NAME_CHARS, `A display name is at most ${MAX_DISPLAY_NAME_CHARS} characters.`)
      .nullable()
      .optional(),
    isAdmin: z.boolean().optional(),
    adminNote: z.string().max(MAX_ADMIN_NOTE_CHARS, `A note is at most ${MAX_ADMIN_NOTE_CHARS} characters.`).nullable().optional(),
    banned: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { error: "Nothing to change." });

const tagId = z.uuid({ error: "That isn't a tag id." });

export interface ListAdminTagsInput {
  tagId?: string;
  search?: string;
  disabledOnly: boolean;
  functionalOnly: boolean;
  sort: AdminTagSort;
  ascending: boolean;
  offset: number;
  limit: number;
}

export const listAdminTagsInputSchema: InputSchema<ListAdminTagsInput> = z.object({
  tagId: tagId.optional(),
  search: z.string().max(MAX_SEARCH_CHARS, "That search is too long.").optional(),
  disabledOnly: z.boolean().default(false),
  functionalOnly: z.boolean().default(false),
  sort: z.enum(ADMIN_TAG_SORTS).default("card_count"),
  ascending: z.boolean().default(false),
  offset: z.int().min(0).max(100_000).default(0),
  limit: z.int().min(1).max(ADMIN_PER_PAGE_MAX).default(25),
});

export interface UpdateAdminTagInput {
  disabled: boolean;
  disabledReason?: string | null;
}

/** The switch is always sent: a reason alone means nothing without saying which way the switch is. */
export const updateAdminTagInputSchema: InputSchema<UpdateAdminTagInput> = z.object({
  disabled: z.boolean({ error: "Say whether the tag is on or off." }),
  disabledReason: z.string().max(MAX_TAG_REASON_CHARS, `A reason is at most ${MAX_TAG_REASON_CHARS} characters.`).nullable().optional(),
});

export interface ListAdminAcceptRatesInput {
  mode?: AdminRecMode;
  days: number;
}

export const listAdminAcceptRatesInputSchema: InputSchema<ListAdminAcceptRatesInput> = z.object({
  mode: z.enum(ADMIN_REC_MODES).optional(),
  days: z.literal(ADMIN_ACCEPT_RATE_DAYS).default(ADMIN_ACCEPT_RATE_DAYS[1]),
});

export interface ListAdminSyncRunsInput {
  runId?: number;
  job?: AdminSyncJob;
  status?: AdminSyncStatus;
  ascending: boolean;
  offset: number;
  limit: number;
}

export const listAdminSyncRunsInputSchema: InputSchema<ListAdminSyncRunsInput> = z.object({
  runId: z.int().min(1).optional(),
  job: z.enum(ADMIN_SYNC_JOBS).optional(),
  status: z.enum(ADMIN_SYNC_STATUSES).optional(),
  ascending: z.boolean().default(false),
  offset: z.int().min(0).max(100_000).default(0),
  limit: z.int().min(1).max(ADMIN_PER_PAGE_MAX).default(25),
});

export interface ListAdminCrawledDecksInput {
  source?: string;
  search?: string;
  offset: number;
  limit: number;
}

export const listAdminCrawledDecksInputSchema: InputSchema<ListAdminCrawledDecksInput> = z.object({
  // The crawled decks' sources. A closed set rather than free text: it reaches a filter on a schema nothing else can see.
  source: z.enum(ADMIN_CRAWLED_DECK_SOURCES).optional(),
  search: z.string().max(MAX_ADMIN_SEARCH_CHARS).optional(),
  offset: z.int().min(0).max(100_000).default(0),
  limit: z.int().min(1).max(ADMIN_PER_PAGE_MAX).default(25),
});

export interface AdminCrawledDeckCardsInput {
  deckId: number;
}

export const adminCrawledDeckCardsInputSchema: InputSchema<AdminCrawledDeckCardsInput> = z.object({
  deckId: z.int().min(1),
});

export interface SearchAdminCollectionInput {
  search: string;
  offset: number;
  limit: number;
  sort: AdminCollectionSort;
  ascending: boolean;
}

export const searchAdminCollectionInputSchema: InputSchema<SearchAdminCollectionInput> = z.object({
  /** Empty lists the whole collection. */
  search: z.string().trim().max(MAX_COLLECTION_SEARCH_CHARS, "That search is too long.").default(""),
  offset: z.int().min(0).max(100_000).default(0),
  limit: z.int().min(1).max(ADMIN_COLLECTION_PAGE).default(ADMIN_COLLECTION_PAGE),
  sort: z.enum(ADMIN_COLLECTION_SORTS).default("name"),
  ascending: z.boolean().default(true),
});

export interface ListAdminFeedbackReportsInput {
  openOnly: boolean;
  offset: number;
  limit: number;
}

export const listAdminFeedbackReportsInputSchema: InputSchema<ListAdminFeedbackReportsInput> = z.object({
  openOnly: z.boolean().default(true),
  offset: z.int().min(0).max(100_000).default(0),
  limit: z.int().min(1).max(ADMIN_PER_PAGE_MAX).default(25),
});

export interface UpdateAdminFeedbackReportInput {
  resolved: boolean;
}

export const updateAdminFeedbackReportInputSchema: InputSchema<UpdateAdminFeedbackReportInput> = z.object({
  resolved: z.boolean({ error: "Say whether the report is resolved." }),
});

/** Matching feedback_report_replies.message's check. */
export const MAX_FEEDBACK_REPLY_CHARS = 5_000;

export interface ReplyAdminFeedbackReportInput {
  message: string;
  /** Resolve the report once the reply is sent. */
  resolve: boolean;
}

export const replyAdminFeedbackReportInputSchema: InputSchema<ReplyAdminFeedbackReportInput> = z.object({
  message: z
    .string({ error: "Write a reply." })
    .trim()
    .min(1, "Write a reply.")
    .max(MAX_FEEDBACK_REPLY_CHARS, `Keep it to ${MAX_FEEDBACK_REPLY_CHARS.toLocaleString("en-US")} characters.`),
  resolve: z.boolean().default(false),
});

export interface ListAdminErrorTicketsInput {
  openOnly: boolean;
  level?: "error" | "warning";
  source?: "server" | "client";
  area?: string;
  muted: AdminErrorMuted;
  origin: AdminErrorOrigins;
  sort: AdminErrorSort;
  offset: number;
  limit: number;
}

export const listAdminErrorTicketsInputSchema: InputSchema<ListAdminErrorTicketsInput> = z.object({
  openOnly: z.boolean().default(true),
  level: z.enum(["error", "warning"]).optional(),
  source: z.enum(["server", "client"]).optional(),
  area: z.string().min(1).max(MAX_ERROR_AREA_CHARS).optional(),
  muted: z.enum(ADMIN_ERROR_MUTED).default("hide"),
  origin: z.enum(ADMIN_ERROR_ORIGINS).default("visitor"),
  sort: z.enum(ADMIN_ERROR_SORTS).default("last_seen"),
  offset: z.int().min(0).max(100_000).default(0),
  limit: z.int().min(1).max(ADMIN_PER_PAGE_MAX).default(25),
});

export interface ResolveAdminErrorTicketsInput {
  ids: number[];
}

export const resolveAdminErrorTicketsInputSchema: InputSchema<ResolveAdminErrorTicketsInput> = z.object({
  ids: z
    .array(z.int().min(1))
    .min(1, "Pick a ticket.")
    .max(ADMIN_BULK_RESOLVE_MAX, `Resolve at most ${ADMIN_BULK_RESOLVE_MAX} tickets at once.`),
});

export interface MuteAdminErrorsInput {
  area: string;
  code?: string;
}

export const muteAdminErrorsInputSchema: InputSchema<MuteAdminErrorsInput> = z.object({
  area: z.string().trim().min(1, "Name the area to mute.").max(MAX_ERROR_AREA_CHARS),
  code: z.string().trim().min(1).max(MAX_ERROR_CODE_CHARS).optional(),
});

export interface UpdateAdminErrorTicketInput {
  resolved: boolean;
}

export const updateAdminErrorTicketInputSchema: InputSchema<UpdateAdminErrorTicketInput> = z.object({
  resolved: z.boolean({ error: "Say whether the ticket is resolved." }),
});

export interface RequestWorkerRunInput {
  duty: string;
}

/** A worker duty or `crawl:<source>`, as worker_requests.duty's check takes it. */
export const requestWorkerRunInputSchema: InputSchema<RequestWorkerRunInput> = z.object({
  duty: z.string({ error: "Say which duty to run." }).regex(WORKER_REQUEST_DUTY, "That isn't a duty the worker runs."),
});

export interface EnableSourceInput {
  source: SwitchableSource;
}

/** One of the sources a refusal switches off; Moxfield isn't one. */
export const enableSourceInputSchema: InputSchema<EnableSourceInput> = z.object({
  source: z.enum(SWITCHABLE_SOURCES, { error: "That source can't be switched on here." }),
});

export interface SetTopdeckCountedInput {
  counted: boolean;
}

export const setTopdeckCountedInputSchema: InputSchema<SetTopdeckCountedInput> = z.object({
  counted: z.boolean({ error: "Say whether TopDeck decks are counted." }),
});

export interface ListAdminAuditLogInput {
  action?: string;
  userId?: string;
  before?: number;
  limit: number;
}

export const listAdminAuditLogInputSchema: InputSchema<ListAdminAuditLogInput> = z.object({
  // An action or a family of them ("admin."): letters, digits, dots and underscores only.
  action: z
    .string()
    .regex(/^[a-z_.]{1,64}$/, { error: "That isn't an action." })
    .optional(),
  userId: uuid.optional(),
  before: z.int().min(1).optional(),
  limit: z.int().min(1).max(ADMIN_PER_PAGE_MAX).default(ADMIN_AUDIT_PAGE),
});

export interface ListAdminDecksInput {
  search?: string;
  visibility: AdminDeckVisibility;
  sort: AdminDeckSort;
  ascending: boolean;
  offset: number;
  limit: number;
}

export const listAdminDecksInputSchema: InputSchema<ListAdminDecksInput> = z.object({
  search: z.string().max(MAX_SEARCH_CHARS, "That search is too long.").optional(),
  visibility: z.enum(ADMIN_DECK_VISIBILITIES).default("public"),
  sort: z.enum(ADMIN_DECK_SORTS).default("updated_at"),
  ascending: z.boolean().default(false),
  offset: z.int().min(0).max(100_000).default(0),
  limit: z.int().min(1).max(ADMIN_PER_PAGE_MAX).default(ADMIN_DECK_PAGE),
});

/** The days of crawl runs the worker's timeline asks for. */
export const adminCrawlRunsInputSchema: InputSchema<{ days: number }> = z.object({
  days: z.int().min(1).max(ADMIN_TIMELINE_MAX_DAYS).default(ADMIN_TIMELINE_DAYS[1]),
});

/** Make a public deck private, or rename it: one change per request. */
export type UpdateAdminDeckInput = { hide: true } | { name: string };

export const updateAdminDeckInputSchema: InputSchema<UpdateAdminDeckInput> = z.union([
  z.object({ hide: z.literal(true) }).strict(),
  z
    .object({
      name: z
        .string()
        .trim()
        .min(1, "A deck needs a name.")
        .max(MAX_DECK_NAME_CHARS, `A deck name is at most ${MAX_DECK_NAME_CHARS} characters.`),
    })
    .strict(),
]);

export interface GetAdminTrendsInput {
  days: number;
  mode?: AdminRecMode;
}

export const getAdminTrendsInputSchema: InputSchema<GetAdminTrendsInput> = z.object({
  days: z.int().min(1).max(ADMIN_TREND_MAX_DAYS).default(ADMIN_TREND_DAYS[0]),
  mode: z.enum(ADMIN_REC_MODES).optional(),
});

export interface GetAdminStepsInput {
  days: number;
}

export const getAdminStepsInputSchema: InputSchema<GetAdminStepsInput> = z.object({
  days: z.int().min(1).max(ADMIN_TREND_MAX_DAYS).default(ADMIN_TREND_DAYS[0]),
});

export interface GetAdminHealthInput {
  hours: number;
}

export const getAdminHealthInputSchema: InputSchema<GetAdminHealthInput> = z.object({
  hours: z
    .int()
    .min(1)
    .max(ADMIN_HEALTH_HOURS[ADMIN_HEALTH_HOURS.length - 1]!)
    .default(ADMIN_HEALTH_HOURS[0]),
});

export interface UpdateAdminSettingInput {
  key: AdminSettingKey;
  /** The new value, checked against the setting's schema and against `expected`'s shape. */
  value: { [key: string]: Json };
  /** The value the editor showed: the save is refused when the stored value has changed since. */
  expected: { [key: string]: Json };
}

const jsonObject = z.record(z.string(), z.json()) as z.ZodType<{ [key: string]: Json }>;

export const updateAdminSettingInputSchema: InputSchema<UpdateAdminSettingInput> = z
  .object({
    key: z.enum(ADMIN_SETTING_KEYS as [AdminSettingKey, ...AdminSettingKey[]], { error: "That setting can't be changed here." }),
    value: jsonObject,
    expected: jsonObject,
  })
  .superRefine((input, ctx) => {
    for (const message of settingProblems(input.key, input.expected, input.value))
      ctx.addIssue({ code: "custom", path: ["value"], message });
  });

/** The longest path a page cache refresh takes: Next.js refuses paths over 1024 characters. */
const MAX_REVALIDATE_PATH_CHARS = 1024;

export interface RevalidateAdminPathInput {
  path: string;
}

/** A site path: from the root, without the query or fragment (they don't name a separate page). */
export const revalidateAdminPathInputSchema: InputSchema<RevalidateAdminPathInput> = z.object({
  path: z
    .string()
    .trim()
    .transform((path) => path.replace(/[?#].*$/, "").replace(/(.)\/+$/, "$1"))
    .pipe(
      z
        .string()
        .max(MAX_REVALIDATE_PATH_CHARS, "That path is too long.")
        .regex(/^\/(?!\/)[^\s]*$/, "A path starts with a single / and has no spaces, like /commander/atraxa-praetors-voice."),
    ),
});

/** The longest an email address can be (RFC 5321's path limit), so a confirmation never needs more. */
const MAX_EMAIL_CHARS = 320;

export interface DeleteAdminUserInput {
  /** The account's email as the admin typed it, or its id when it has none. */
  confirm: string;
}

export const deleteAdminUserInputSchema: InputSchema<DeleteAdminUserInput> = z.object({
  confirm: z
    .string({ error: "Type the account's email to confirm." })
    .trim()
    .min(1, "Type the account's email to confirm.")
    .max(MAX_EMAIL_CHARS, "That is longer than any email address."),
});

/** Puts a card on the Game Changer list in a category, moves it, or (category null) takes it off. */
export interface SetAdminGameChangerInput {
  cardId: number;
  category: string | null;
}

export const setAdminGameChangerInputSchema: InputSchema<SetAdminGameChangerInput> = z.object({
  cardId: z.int({ error: "That isn't a card." }).min(1, "That isn't a card."),
  category: z
    .string()
    .max(MAX_GAME_CHANGER_CATEGORY_CHARS, "No such category.")
    .regex(GAME_CHANGER_CATEGORY_KEY, "No such category.")
    .nullable(),
});

/** Sets the site alert, or (an empty text) clears it. The level only matters with a text. */
export interface SetAdminSiteAlertInput {
  level: SiteAlertLevel;
  text: string;
}

export const setAdminSiteAlertInputSchema: InputSchema<SetAdminSiteAlertInput> = z.object({
  level: z.enum(SITE_ALERT_LEVELS, { error: "Pick an alert type." }),
  text: z.string({ error: "Write the alert." }).trim().max(SITE_ALERT_MAX_CHARS, `An alert is at most ${SITE_ALERT_MAX_CHARS} characters.`),
});
