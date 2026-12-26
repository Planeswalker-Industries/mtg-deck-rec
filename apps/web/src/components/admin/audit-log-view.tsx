"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { ListFilter, X } from "lucide-react";
import { cn } from "cn";
import { ADMIN_AUDIT_ACTIONS, type AdminAuditEntry, type AdminAuditPage } from "@/lib/admin/types";
import { settingChanges, type Json } from "@/lib/admin/settings";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { TEXT_LINK } from "@/lib/constants";
import { USERS_QUERY } from "./accounts-view";
import { adminApi } from "./api";
import { Board, Nothing } from "./console/board";
import { Choice } from "./console/fields";
import { ConsolePage } from "./console/page";
import { ConsoleTable, type Column } from "./console/table";
import { when } from "./format";

/** Each action as a person would say it. Anything not listed shows as stored. */
const ACTION_LABEL: Record<string, string> = {
  "admin.view_user_decks": "Viewed an account's decks",
  "admin.view_deck": "Viewed a saved deck's cards",
  "admin.view_private_decks": "Listed decks, private ones included",
  "admin.view_user_private_decks": "Saw an account's private decks in the list",
  "admin.view_user_collection": "Viewed an account's collection",
  "admin.search_user_collection": "Read an account's collection",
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
  "admin.source_enable": "Switched a source back on",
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
  "admin.search_user_collection": "Collections read",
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
  "admin.source_enable": "Sources switched on",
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
 * The audit log: every admin action and every look at a player's data, newest first. Filtered by kind of action and by
 * an account (as the one who acted or the one acted on), both in the address so a filtered view can be linked to: an
 * account's "Audit log" button opens it for that account.
 */
export function AuditLogView() {
  const [params, setParams] = useSearchParams();
  const action = params.get("action");
  const userId = params.get("user");
  const query = useInfiniteQuery({
    queryKey: ["admin", "audit-log", action, userId],
    queryFn: ({ pageParam }) => adminApi.getAuditLog({ action, userId }, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (last: AdminAuditPage) => last.nextBefore,
  });
  const entries = query.data?.pages.flatMap((page) => page.entries) ?? null;
  // The filtered account's address even when no row names it; a deleted account is found in the rows.
  const user = useQuery({
    queryKey: [...USERS_QUERY, "one", userId],
    queryFn: () => adminApi.getUser(userId!),
    enabled: userId !== null,
    retry: false,
  });

  function setFilter(key: "action" | "user", value: string | null) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }
  const columns: readonly Column<AdminAuditEntry, never>[] = [
    { key: "action", label: "What", render: (e) => <span className="font-semibold">{ACTION_LABEL[e.action] ?? e.action}</span> },
    {
      key: "when",
      label: "When",
      render: (e) => (
        <time dateTime={e.createdAt} className="whitespace-nowrap text-muted-foreground">
          {when(e.createdAt)}
        </time>
      ),
    },
    {
      key: "by",
      label: "By",
      render: (e) => <Who id={e.actor} email={e.actorEmail} fallback="The system" onOnly={(id) => setFilter("user", id)} />,
    },
    {
      key: "on",
      label: "On",
      render: (e) =>
        e.targetUser !== null || e.payload.user_id !== undefined ? (
          <Who
            id={e.targetUser}
            email={e.targetEmail ?? (typeof e.payload.email === "string" ? e.payload.email : null)}
            fallback="A deleted account"
            onOnly={(id) => setFilter("user", id)}
          />
        ) : null,
    },
    { key: "details", label: "Details", render: (e) => <Details entry={e} /> },
  ];

  return (
    <ConsolePage
      title="Audit log"
      tools={
        <>
          {userId && (
            <Button type="button" variant="outline" size="lg" className="max-w-full" onClick={() => setFilter("user", null)}>
              <span className="truncate">{user.data?.email ?? emailOf(entries, userId) ?? userId}</span>
              <X aria-hidden />
              <span className="sr-only">Show every account</span>
            </Button>
          )}
          <Choice
            label="Kind of action"
            value={action ?? ""}
            options={[
              { value: "", label: "Everything" },
              ...ADMIN_AUDIT_ACTIONS.map((a) => ({ value: a as string, label: FILTER_LABEL[a] })),
            ]}
            onChange={(value) => setFilter("action", value || null)}
          />
        </>
      }
    >
      <Board flush label="Audit log">
        {query.isError ? (
          <ErrorText className="p-5">{query.error.message}</ErrorText>
        ) : (
          <ConsoleTable
            label="Audit log"
            columns={columns}
            rows={entries}
            rowKey={(e) => e.id}
            busy={query.isFetching && !query.isFetchingNextPage}
            empty={<Nothing>{action || userId ? "Nothing recorded that matches." : "Nothing recorded yet."}</Nothing>}
          />
        )}
        {query.hasNextPage && (
          <Button
            type="button"
            variant="ghost"
            className="h-12 rounded-none border-t border-seam"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            Older
          </Button>
        )}
      </Board>
    </ConsolePage>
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

/** An account in a row: its address links to its record, and the filter beside it narrows the log to it. */
function Who({ id, email, fallback, onOnly }: { id: string | null; email: string | null; fallback: string; onOnly: (id: string) => void }) {
  if (!id) return <span className="text-muted-foreground">{email ?? fallback}</span>;
  return (
    <span className="flex items-center gap-0.5">
      <Link to={`/users/${id}/show`} className={cn(TEXT_LINK, "max-w-52 truncate")}>
        {email ?? id}
      </Link>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`Only ${email ?? id}`}
        title="Only this account"
        onClick={() => onOnly(id)}
      >
        <ListFilter aria-hidden />
      </Button>
    </span>
  );
}

/** What the row recorded: a setting's change as what moved from what to what, anything else as its facts. */
function Details({ entry }: { entry: AdminAuditEntry }) {
  if (entry.action === "admin.settings") {
    const { key, from, to } = entry.payload as { key?: unknown; from?: Json; to?: Json };
    return (
      <ul className="font-mono text-xs">
        <li className="text-muted-foreground">{String(key)}</li>
        {settingChanges(from ?? null, to ?? null).map((c) => (
          <li key={c.path.join(".")} className="break-all">
            {c.path.join(" › ")}: {JSON.stringify(c.from)} to {JSON.stringify(c.to)}
          </li>
        ))}
      </ul>
    );
  }
  const facts = Object.entries(entry.payload).filter(([key]) => key !== "user_id" && key !== "email");
  if (facts.length === 0) return null;
  return (
    <dl className="flex max-w-2xl flex-wrap gap-x-4 text-sm">
      {facts.map(([key, value]) => {
        const text =
          Array.isArray(value) && key === "user_ids"
            ? value.length.toLocaleString()
            : typeof value === "string"
              ? value
              : JSON.stringify(value);
        return (
          <div key={key} className="flex min-w-0 gap-1.5">
            <dt className="text-muted-foreground">{FACT_LABEL[key] ?? key}</dt>
            <dd className="min-w-0 break-all">
              {key === "deck_id" && typeof value === "string" ? (
                <Link to={`/decks/${value}`} className={TEXT_LINK}>
                  open
                </Link>
              ) : (
                <span className="line-clamp-2">{text}</span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/** The payload's keys that read badly as stored. */
const FACT_LABEL: Record<string, string> = {
  deck_id: "deck",
  user_ids: "accounts",
  search_chars: "letters searched",
  offset: "from row",
  tag_id: "tag",
  display_name: "name",
};
