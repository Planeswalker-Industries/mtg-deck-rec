"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Lock } from "lucide-react";
import { cn } from "cn";
import {
  ADMIN_DECK_PAGE,
  ADMIN_DECK_SORTS,
  ADMIN_DECK_VISIBILITIES,
  type AdminDeck,
  type AdminDeckSort,
  type AdminDeckVisibility,
} from "@/lib/admin/types";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FOCUS_RING, TEXT_LINK } from "@/lib/constants";
import { adminApi } from "./api";
import { Board, Nothing } from "./console/board";
import { SearchBox } from "./console/fields";
import { ConsolePage } from "./console/page";
import { ConsoleTable, Pager, SortChoice, type Column } from "./console/table";
import { useListAddress } from "./console/use-list-address";
import { DECKS_QUERY } from "./deck-actions";
import { ago, day, when } from "./format";
import { ONE_LOOK } from "./one-look";

/** Public first: listing private decks is a look at each owner's data, so it is asked for rather than walked into. */
const DEFAULTS = { sort: "updated_at", ascending: false, scope: "public" } as const;
const SCOPES: readonly AdminDeckVisibility[] = ["public", "private", "all"];
const LABEL: Record<AdminDeckVisibility, string> = { all: "All", public: "Public", private: "Private" };

const COLUMNS: readonly Column<AdminDeck, AdminDeckSort>[] = [
  {
    key: "name",
    label: "Deck",
    sort: "name",
    render: (deck) => (
      <span className="flex min-w-0 flex-col">
        <Link to={`/decks/${deck.id}`} className={cn(FOCUS_RING, "truncate font-semibold text-primary sm:max-w-80")}>
          {deck.name}
        </Link>
        {/* A deck saved under its commander's name says it once. */}
        {deck.commanderNames.join(" and ") !== deck.name && (
          <span className="truncate text-muted-foreground sm:max-w-80">{deck.commanderNames.join(" and ") || "No commander"}</span>
        )}
      </span>
    ),
  },
  {
    key: "updated",
    label: "Updated",
    sort: "updated_at",
    figure: true,
    render: (deck) => (
      <time dateTime={deck.updatedAt} title={when(deck.updatedAt)}>
        {ago(deck.updatedAt)}
      </time>
    ),
  },
  {
    key: "owner",
    label: "Owner",
    sort: "owner_email",
    render: (deck) => (
      <Link to={`/users/${deck.userId}/show`} className={cn(TEXT_LINK, "whitespace-nowrap")}>
        {deck.ownerEmail ?? deck.ownerName ?? deck.userId}
      </Link>
    ),
  },
  {
    key: "visibility",
    label: "Visibility",
    render: (deck) =>
      deck.isPublic ? (
        <span className="text-muted-foreground">Public</span>
      ) : (
        <span className="flex items-center gap-1.5">
          <Lock aria-hidden className="size-3.5" />
          Private
        </span>
      ),
  },
  { key: "cards", label: "Cards", sort: "card_count", figure: true, render: (deck) => <span className="font-mono">{deck.cardCount}</span> },
  {
    key: "bracket",
    label: "Bracket",
    sort: "bracket",
    figure: true,
    render: (deck) =>
      deck.bracket ? <span className="font-mono">{deck.bracket}</span> : <span className="text-muted-foreground">None</span>,
  },
  {
    key: "built",
    label: "Built",
    sort: "is_built",
    figure: true,
    render: (deck) => (deck.isBuilt ? "Yes" : <span className="text-muted-foreground">No</span>),
  },
  {
    key: "created",
    label: "Saved",
    sort: "created_at",
    figure: true,
    render: (deck) => <time dateTime={deck.createdAt}>{day(deck.createdAt)}</time>,
  },
];

/**
 * Every saved deck, whoever may see its page. A list that can hold private decks is a look the database records, so a
 * page of it is read once and kept.
 */
export function DecksView() {
  const navigate = useNavigate();
  const { list, change } = useListAddress<AdminDeckSort, AdminDeckVisibility>(DEFAULTS, ADMIN_DECK_SORTS, ADMIN_DECK_VISIBILITIES);
  const decks = useQuery({
    queryKey: [...DECKS_QUERY, "list", list],
    queryFn: () =>
      adminApi.getDecks({ search: list.search, visibility: list.scope, sort: list.sort, ascending: list.ascending, offset: list.offset }),
    placeholderData: keepPreviousData,
    ...ONE_LOOK,
  });
  return (
    <ConsolePage
      title="Decks"
      beside={
        <SegmentedControl
          label="Visibility"
          options={SCOPES.map((v) => ({
            value: v,
            label: v === list.scope && decks.data ? `${LABEL[v]} ${decks.data.total.toLocaleString()}` : LABEL[v],
          }))}
          value={list.scope}
          onChange={(scope) => change({ scope })}
        />
      }
      tools={
        <>
          <SearchBox
            label="Search decks"
            placeholder="Deck name, code or owner's email"
            value={list.search}
            onSearch={(search) => change({ search })}
          />
          <SortChoice columns={COLUMNS} sorting={list} onSort={change} className="sm:hidden" />
        </>
      }
    >
      <Board flush label="Decks">
        {decks.isError ? (
          <ErrorText className="p-5">{decks.error.message}</ErrorText>
        ) : (
          <ConsoleTable
            label="Decks"
            columns={COLUMNS}
            rows={decks.data?.decks ?? null}
            rowKey={(deck) => deck.id}
            onOpen={(deck) => void navigate(`/decks/${deck.id}`)}
            sorting={list}
            onSort={change}
            busy={decks.isPlaceholderData}
            empty={<Nothing>{list.search ? "No deck matches that." : "No decks here yet."}</Nothing>}
          />
        )}
        {decks.data && (
          <Pager offset={list.offset} limit={ADMIN_DECK_PAGE} total={decks.data.total} onOffset={(offset) => change({ offset })} />
        )}
      </Board>
    </ConsolePage>
  );
}
