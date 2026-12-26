"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Ban, ShieldCheck } from "lucide-react";
import { cn } from "cn";
import { ADMIN_USER_SORTS, type AdminUser, type AdminUserSort } from "@/lib/admin/types";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FOCUS_RING, TEXT_LINK } from "@/lib/constants";
import { AccountSheet, type AccountTab } from "./account-sheet";
import { adminApi, type AccountScope } from "./api";
import { Board, Nothing } from "./console/board";
import { SearchBox } from "./console/fields";
import { ConsolePage } from "./console/page";
import { ListAndSheet } from "./console/record-sheet";
import { ConsoleTable, Pager, SortChoice, type Column } from "./console/table";
import { useListAddress } from "./console/use-list-address";
import { useWide } from "./console/use-wide";
import { ago, day, when } from "./format";

export const USERS_QUERY = ["admin", "users"] as const;
/** About two screens of rows: enough to scan, few enough that each page's counts are quick. */
const PER_PAGE = 50;

const DEFAULTS = { sort: "last_seen_at", ascending: false, scope: "all" } as const;
const SCOPES: readonly { value: AccountScope; label: string }[] = [
  { value: "all", label: "Everyone" },
  { value: "admins", label: "Admins" },
  { value: "banned", label: "Banned" },
];
const SCOPE_VALUES = SCOPES.map((s) => s.value);

const count = (n: number) => <span className={cn("font-mono", n === 0 && "text-muted-foreground")}>{n.toLocaleString()}</span>;
const moment = (iso: string | null, none = "Never") =>
  iso ? (
    <time dateTime={iso} title={when(iso)}>
      {ago(iso)}
    </time>
  ) : (
    <span className="text-muted-foreground">{none}</span>
  );
const date = (iso: string) => (
  <time dateTime={iso} title={when(iso)}>
    {day(iso)}
  </time>
);

/** A count that opens what it counts, in the player's record. */
const Into = ({ user, tab, n, what }: { user: AdminUser; tab: AccountTab; n: number; what: string }) =>
  n === 0 ? (
    count(n)
  ) : (
    <Link to={`/users/${user.id}/show/${tab}`} aria-label={`${n.toLocaleString()} ${what}`} className={cn(TEXT_LINK, "font-mono")}>
      {n.toLocaleString()}
    </Link>
  );

/** Everything the site keeps about an account, a column each, and every one of them sorts. */
const COLUMNS: readonly Column<AdminUser, AdminUserSort>[] = [
  {
    key: "email",
    label: "Account",
    sort: "email",
    render: (user) => (
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <Link to={`/users/${user.id}/show`} className={cn(FOCUS_RING, "min-w-0 truncate font-semibold text-primary sm:max-w-64")}>
            {user.email ?? user.id}
          </Link>
          {user.isAdmin && <ShieldCheck role="img" aria-label="Platform admin" className="size-4 shrink-0" />}
          {user.banned && (
            <span className="flex shrink-0 items-center gap-1 text-sm font-semibold text-destructive">
              <Ban aria-hidden className="size-4" />
              Banned
            </span>
          )}
        </span>
        {user.displayName && <span className="truncate text-sm text-muted-foreground sm:max-w-64">{user.displayName}</span>}
      </span>
    ),
  },
  { key: "seen", label: "Last seen", sort: "last_seen_at", figure: true, render: (u) => moment(u.lastSeenAt) },
  {
    key: "decks",
    label: "Decks",
    sort: "deck_count",
    figure: true,
    render: (u) => <Into user={u} tab="decks" n={u.deckCount} what="decks" />,
  },
  { key: "private", label: "Private", sort: "private_deck_count", figure: true, render: (u) => count(u.privateDeckCount) },
  {
    key: "copies",
    label: "Cards owned",
    sort: "copies_owned",
    figure: true,
    render: (u) => <Into user={u} tab="collection" n={u.copiesOwned} what="cards owned" />,
  },
  { key: "entries", label: "Entries", sort: "collection_count", figure: true, render: (u) => count(u.collectionCount) },
  {
    key: "shared",
    label: "Shared",
    sort: "collection_shared",
    figure: true,
    render: (u) => (u.collectionShared ? "Yes" : <span className="text-muted-foreground">No</span>),
  },
  { key: "import", label: "Last import", sort: "last_import_at", figure: true, render: (u) => moment(u.lastImportAt) },
  { key: "journeys", label: "Journeys", sort: "journey_count", figure: true, render: (u) => count(u.journeyCount) },
  { key: "pasted", label: "Pasted", sort: "journeys_pasted", figure: true, render: (u) => count(u.journeysPasted) },
  { key: "built", label: "Built", sort: "journeys_built", figure: true, render: (u) => count(u.journeysBuilt) },
  { key: "judged", label: "Cards judged", sort: "cards_judged", figure: true, render: (u) => count(u.cardsJudged) },
  { key: "errors", label: "Errors hit", sort: "error_count", figure: true, render: (u) => count(u.errorCount) },
  { key: "joined", label: "Joined", sort: "created_at", figure: true, render: (u) => date(u.createdAt) },
  {
    key: "confirmed",
    label: "Email confirmed",
    sort: "email_confirmed_at",
    figure: true,
    render: (u) => (u.emailConfirmedAt ? date(u.emailConfirmedAt) : <span className="text-muted-foreground">Not yet</span>),
  },
];
const NAME_COLUMN: Column<AdminUser, AdminUserSort> = {
  key: "name",
  label: "Display name",
  sort: "display_name",
  render: (u) => u.displayName ?? "",
};
/** Who got in and why, beside the rest when the list is of admins. */
const ADMIN_COLUMNS: readonly Column<AdminUser, AdminUserSort>[] = [
  { key: "since", label: "Admin since", sort: "admin_since", figure: true, render: (u) => (u.adminSince ? date(u.adminSince) : "") },
  { key: "why", label: "Why", render: (u) => <span className="line-clamp-1 max-w-80">{u.adminNote}</span> },
];

const TABS: readonly AccountTab[] = ["account", "decks", "collection", "edit"];

/**
 * Every account with everything tracked about it, each column sortable, and one press from any deck or card a player
 * has: the counts open the player's decks and collection, private ones included. Opening either is a look the database
 * records, so an account's own page alone records nothing.
 */
export function AccountsView() {
  const navigate = useNavigate();
  const params = useParams();
  const beside = useWide("split");
  const { list, change, address } = useListAddress<AdminUserSort, AccountScope>(DEFAULTS, ADMIN_USER_SORTS, SCOPE_VALUES);
  const users = useQuery({
    queryKey: [...USERS_QUERY, list],
    queryFn: () => adminApi.getUsers({ ...list, limit: PER_PAGE }),
    placeholderData: keepPreviousData,
  });

  const openId = params.id ?? null;
  // `/users/<id>` alone is where an account was edited before the console; links to it still are.
  const tab = openId === null ? null : params.show === undefined ? "edit" : (TABS.find((t) => t === params.tab) ?? "account");
  const go = (id: string, to: AccountTab) => void navigate(`/users/${id}/show${to === "account" ? "" : `/${to}`}${address}`);

  const all = list.scope === "admins" ? [COLUMNS[0]!, ...ADMIN_COLUMNS, ...COLUMNS.slice(1)] : COLUMNS;
  const sorted = all.find((c) => c.sort === list.sort);
  // With a record open there is room for who it is and what the list is sorted by; a narrow record leaves two more.
  const kept = tab === "collection" ? ["email"] : ["email", "decks", "copies"];
  const columns = openId !== null && beside ? all.filter((c) => kept.includes(c.key) || c === sorted) : all;

  return (
    <ConsolePage
      title="Accounts"
      record={openId !== null}
      beside={
        <SegmentedControl
          label="Show"
          options={SCOPES.map((s) => ({
            ...s,
            label: s.value === list.scope && users.data ? `${s.label} ${users.data.total.toLocaleString()}` : s.label,
          }))}
          value={list.scope}
          onChange={(scope) => change({ scope })}
        />
      }
      tools={
        <>
          <SearchBox
            label="Search accounts"
            placeholder="Email, name or id"
            value={list.search}
            onSearch={(search) => change({ search })}
          />
          <SortChoice columns={[...all, NAME_COLUMN]} sorting={list} onSort={change} />
        </>
      }
    >
      <ListAndSheet
        split={tab === "collection" ? "wide" : "narrow"}
        list={
          <Board flush label="Accounts">
            {users.isError ? (
              <ErrorText className="p-5">{users.error.message}</ErrorText>
            ) : (
              <ConsoleTable
                label="Accounts"
                columns={columns}
                rows={users.data?.users ?? null}
                rowKey={(user) => user.id}
                openKey={openId}
                onOpen={(user) => go(user.id, tab === null || tab === "edit" ? "account" : tab)}
                sorting={list}
                onSort={change}
                busy={users.isPlaceholderData}
                empty={
                  <Nothing>
                    {list.search ? "No account matches that." : list.scope === "banned" ? "Nobody is banned." : "No accounts yet."}
                  </Nothing>
                }
              />
            )}
            {users.data && (
              <Pager offset={list.offset} limit={PER_PAGE} total={users.data.total} onOffset={(offset) => change({ offset })} />
            )}
          </Board>
        }
        sheet={
          openId !== null &&
          tab !== null && (
            <AccountSheet
              key={openId}
              id={openId}
              tab={tab}
              onTab={(to) => go(openId, to)}
              onClose={() => void navigate(`/users${address}`)}
            />
          )
        }
      />
    </ConsolePage>
  );
}
