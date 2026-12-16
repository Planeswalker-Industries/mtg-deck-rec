"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { Title, useDataProvider, useGetOne } from "react-admin";
import { Link as RouterLink, useSearchParams } from "react-router-dom";
import { ScrollText, X } from "lucide-react";
import { cn } from "cn";
import { ADMIN_AUDIT_ACTIONS, type AdminAuditEntry, type AdminAuditPage, type AdminUser } from "@/lib/admin/types";
import { settingChanges, type Json } from "@/lib/admin/settings";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import { TEXT_LINK, FOCUS_RING, NATIVE_SELECT } from "@/lib/constants";
import type { AdminDataProvider } from "./data-provider";

/** Placeholder lines while the first page loads. */
const SKELETON_ROWS = 6;

const WHEN = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium" });

/** Each action as a person would say it. Anything not listed shows as stored. */
const ACTION_LABEL: Record<string, string> = {
  "admin.view_user_decks": "Viewed an account's decks",
  "admin.view_deck": "Viewed a saved deck's cards",
  "admin.view_user_collection": "Viewed an account's collection",
  "admin.search_user_collection": "Searched an account's collection",
  "admin.grant": "Granted platform admin",
  "admin.revoke": "Revoked platform admin",
  "admin.ban": "Banned an account",
  "admin.unban": "Lifted a ban",
  "admin.display_name": "Changed a display name",
  "admin.delete_user": "Deleted an account",
  "admin.tag_disable": "Switched a tag off",
  "admin.tag_enable": "Switched a tag on",
  "admin.report_resolve": "Resolved a feedback report",
  "admin.report_reopen": "Reopened a feedback report",
  "admin.report_reply": "Replied to a feedback report",
  "admin.error_ticket_resolve": "Resolved an error ticket",
  "admin.error_ticket_reopen": "Reopened an error ticket",
  "admin.error_mute": "Muted an error area or code",
  "admin.error_unmute": "Lifted an error mute",
  "admin.request_worker_run": "Asked the worker for a run",
  "admin.topdeck_counted": "Counted TopDeck in recommendations",
  "admin.topdeck_uncounted": "Stopped counting TopDeck",
  "admin.deck_hide": "Made a deck private",
  "admin.deck_rename": "Renamed a deck",
  "admin.settings": "Changed a setting",
  "admin.game_changer_set": "Added or moved a Game Changer",
  "admin.game_changer_remove": "Removed a Game Changer",
  "admin.site_alert_set": "Set the site alert",
  "admin.site_alert_clear": "Cleared the site alert",
  "account.delete_self": "Deleted their own account",
  "crawl.disabled": "A crawl source switched itself off",
  "topdeck.disabled": "TopDeck switched itself off",
  "edhrec.disabled": "EDHREC switched itself off",
  share_import_source_disabled: "A share-link import source switched itself off",
};

/** The filter's choices: one action, or a family of them (a trailing dot). */
const FILTER_LABEL: Record<(typeof ADMIN_AUDIT_ACTIONS)[number], string> = {
  "admin.view_": "Looks at a player's data",
  "admin.search_user_collection": "Collection searches",
  "admin.grant": "Admin grants",
  "admin.revoke": "Admin revokes",
  "admin.ban": "Bans",
  "admin.unban": "Lifted bans",
  "admin.display_name": "Display name changes",
  "admin.delete_user": "Account deletions",
  "admin.tag_": "Tag switches",
  "admin.report_": "Feedback reports",
  "admin.error_": "Error tickets and mutes",
  "admin.request_worker_run": "Run now asks",
  "admin.topdeck_": "TopDeck switch",
  "admin.deck_": "Deck moderation",
  "admin.settings": "Settings changes",
  "admin.game_changer_": "Game Changer list",
  "admin.site_alert_": "Site alert",
  "admin.": "Everything an admin did",
  "account.": "Players' own account actions",
  "crawl.": "Crawl sources",
  "topdeck.": "TopDeck fetch",
  "edhrec.": "EDHREC fetch",
  share_import_source_disabled: "Share-link imports",
};

/**
 * The audit log: every admin action and every look at a player's data, newest first. Filtered by kind of action and
 * by an account (as the one who acted or the one acted on), both in the address so a filtered view can be linked to:
 * the user page's "Audit log" link opens it for that account.
 */
export function AuditLogView() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const [params, setParams] = useSearchParams();
  const action = params.get("action");
  const userId = params.get("user");
  const query = useInfiniteQuery({
    queryKey: ["admin", "audit-log", action, userId],
    queryFn: ({ pageParam }) => dataProvider.getAuditLog({ action, userId }, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (last: AdminAuditPage) => last.nextBefore,
  });
  const entries = query.data?.pages.flatMap((page) => page.entries) ?? null;
  // The filtered account's address even when no row on the page names it; a deleted account is found in the rows.
  const user = useGetOne<AdminUser>("users", { id: userId ?? "" }, { enabled: userId !== null, retry: false });

  function setFilter(key: "action" | "user", value: string | null) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Audit log" />
      <p className="max-w-prose text-sm text-muted-foreground">
        Every admin action and every look at a player&apos;s decks or collection, newest first. A search is recorded by its length, never
        its text.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Show</span>
          <select value={action ?? ""} onChange={(e) => setFilter("action", e.target.value || null)} className={NATIVE_SELECT}>
            <option value="">Everything</option>
            {ADMIN_AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {FILTER_LABEL[a]}
              </option>
            ))}
          </select>
        </label>
        {userId && (
          <Button type="button" variant="outline" className="h-11 gap-1.5 px-3 sm:h-9" onClick={() => setFilter("user", null)}>
            <span className="font-mono text-xs">{user.data?.email ?? emailOf(entries, userId) ?? userId}</span>
            <X aria-hidden className="size-4" />
            <span className="sr-only">Show every account</span>
          </Button>
        )}
      </div>

      {query.isError && <ErrorText>{query.error.message}</ErrorText>}

      <div className="flex min-w-0 flex-col gap-4 border-t border-seam pt-4">
        {entries === null && !query.isError && (
          <div className="flex flex-col gap-2" role="status" aria-label="Loading the audit log">
            {Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        )}
        {entries !== null && entries.length === 0 && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <ScrollText aria-hidden className="size-4" />
            Nothing recorded{action || userId ? " that matches" : " yet"}.
          </p>
        )}
        {entries !== null && entries.length > 0 && (
          <ol aria-label="Audit log" className={cn("flex flex-col divide-y divide-seam", query.isFetching && "opacity-60")}>
            {entries.map((entry) => (
              <AuditRow key={entry.id} entry={entry} onUser={(id) => setFilter("user", id)} />
            ))}
          </ol>
        )}
        {query.hasNextPage && (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            More
          </Button>
        )}
      </div>
    </div>
  );
}

/** The filtered account's address, from any row that names it, as the actor or as the one acted on. */
function emailOf(entries: AdminAuditEntry[] | null, userId: string): string | null {
  for (const e of entries ?? []) {
    if (e.actor === userId && e.actorEmail) return e.actorEmail;
    if (e.targetUser === userId && e.targetEmail) return e.targetEmail;
  }
  return null;
}

/** Payload facts worth a glance; ids already shown as accounts are left out. A setting's change lists what moved. */
function facts(entry: AdminAuditEntry): string {
  if (entry.action === "admin.settings") {
    const { key, from, to } = entry.payload as { key?: unknown; from?: Json; to?: Json };
    const moved = settingChanges(from ?? null, to ?? null).map(
      (c) => `${c.path.join(" › ")} ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`,
    );
    return [String(key), ...moved].join(" · ");
  }
  return Object.entries(entry.payload)
    .filter(([key]) => key !== "user_id" && key !== "email")
    .map(([key, value]) => `${key} ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(" · ");
}

function AuditRow({ entry, onUser }: { entry: AdminAuditEntry; onUser: (id: string) => void }) {
  const detail = facts(entry);
  return (
    <li className="flex min-w-0 flex-col gap-1 py-2.5 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="text-sm font-semibold">{ACTION_LABEL[entry.action] ?? entry.action}</span>
        <time dateTime={entry.createdAt} className="text-xs text-muted-foreground tabular-nums">
          {WHEN.format(new Date(entry.createdAt))}
        </time>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <Who label="By" id={entry.actor} email={entry.actorEmail} fallback="the system" onUser={onUser} />
        {entry.targetUser !== null || entry.payload.user_id !== undefined ? (
          <Who
            label="on"
            id={entry.targetUser}
            email={entry.targetEmail ?? (typeof entry.payload.email === "string" ? entry.payload.email : null)}
            fallback="a deleted account"
            onUser={onUser}
          />
        ) : null}
        {detail && <span className="min-w-0 break-all font-mono">{detail}</span>}
      </div>
    </li>
  );
}

/** An account in a row: its address links to its page, and the funnel filters the log to it. */
function Who({
  label,
  id,
  email,
  fallback,
  onUser,
}: {
  label: string;
  id: string | null;
  email: string | null;
  fallback: string;
  onUser: (id: string) => void;
}) {
  if (!id) return <span>{`${label} ${email ?? fallback}`}</span>;
  return (
    <span className="flex items-baseline gap-1">
      {label}
      <RouterLink to={`/users/${id}/show`} className={cn(TEXT_LINK, "break-all")}>
        {email ?? id}
      </RouterLink>
      <button
        type="button"
        onClick={() => onUser(id)}
        className={`${FOCUS_RING} rounded px-1 text-primary underline decoration-dotted underline-offset-2`}
      >
        only this account
      </button>
    </span>
  );
}
