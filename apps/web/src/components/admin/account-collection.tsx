"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Library, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import {
  ADMIN_COLLECTION_PAGE,
  MAX_ADMIN_USER_IMPORTS,
  MAX_COLLECTION_SEARCH_CHARS,
  type AdminCollectionImport,
  type AdminCollectionItem,
  type AdminCollectionSort,
} from "@/lib/admin/types";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import { LABEL_TITLE, TEXT_LINK } from "@/lib/constants";
import { formatAsOf, formatUsd } from "@/lib/format";
import { Recorded } from "./account-sheet";
import { adminApi } from "./api";
import { SearchBox } from "./console/fields";
import { Facts } from "./console/record-sheet";
import { ConsoleTable, Pager, SortChoice, type Column, type Sorting } from "./console/table";
import { when } from "./format";
import { ONE_LOOK } from "./one-look";

/** An import commits within seconds of starting; one still open an hour later was abandoned by the player. */
const STALE_IMPORT_MS = 60 * 60 * 1000;

const isAbandoned = (item: AdminCollectionImport) => item.status === "open" && Date.now() - Date.parse(item.createdAt) > STALE_IMPORT_MS;

/** The app an import came from, as players know it. */
const SOURCE_APP: Record<AdminCollectionImport["sourceApp"], string> = {
  manabox: "ManaBox",
  moxfield: "Moxfield",
  tcgplayer: "TCGplayer",
  generic_csv: "CSV",
  generic_json: "JSON",
  text: "Pasted text",
};

/** Nonfoil is the default and goes unsaid. */
const FINISH: Record<AdminCollectionItem["finish"], string> = { nonfoil: "", foil: "Foil", etched: "Etched" };
const usd = (value: number | null): ReactNode =>
  value === null ? <span className="text-muted-foreground">None</span> : <span className="font-mono">{formatUsd(value)}</span>;

const COLUMNS: readonly Column<AdminCollectionItem, AdminCollectionSort>[] = [
  {
    key: "name",
    label: "Card",
    sort: "name",
    render: (item) => (
      <span className="flex min-w-0 flex-col">
        <Link href={`/card/${item.slug}` as Route} className={cn(TEXT_LINK, "w-fit")}>
          {item.cardName}
        </Link>
        <span className="text-muted-foreground">
          {[FINISH[item.finish], item.condition.replaceAll("_", " "), item.lang.toUpperCase()].filter(Boolean).join(", ")}
        </span>
      </span>
    ),
  },
  {
    key: "set",
    label: "Printing",
    sort: "set",
    render: (item) => (
      <span className="whitespace-nowrap">{item.setCode ? `${item.setCode.toUpperCase()} ${item.collectorNumber ?? ""}` : "Any"}</span>
    ),
  },
  {
    key: "quantity",
    label: "Copies",
    sort: "quantity",
    figure: true,
    render: (item) => <span className="font-mono">{item.quantity.toLocaleString()}</span>,
  },
  { key: "price", label: "Price", sort: "price", figure: true, render: (item) => usd(item.priceUsd) },
  {
    key: "value",
    label: "Value",
    sort: "value",
    figure: true,
    render: (item) => usd(item.priceUsd === null ? null : item.priceUsd * item.quantity),
  },
];

/** The whole collection, shared or not: what it adds up to, every entry sorted any way, and where it was imported from. */
export function AccountCollection({ userId }: { userId: string }) {
  const totals = useQuery({
    queryKey: ["admin", "user-collection", userId],
    queryFn: () => adminApi.getUserCollection(userId),
    ...ONE_LOOK,
  });
  if (totals.isError) return <ErrorText>{totals.error.message}</ErrorText>;
  if (!totals.data) return <Skeleton className="h-64 w-full" role="status" aria-label="Loading the collection" />;
  const { data } = totals;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {data.entries === 0 ? (
        <p className="flex items-center gap-2 py-4 text-muted-foreground">
          <Library aria-hidden className="size-5" />
          No collection.
        </p>
      ) : (
        <>
          <Facts
            facts={[
              [
                "Value",
                <span key="v">
                  <span className="font-mono">{formatUsd(data.valueUsd)}</span>
                  {data.pricesAsOf && <span className="text-sm text-muted-foreground"> {formatAsOf(data.pricesAsOf)}</span>}
                </span>,
              ],
              ["Copies", data.totalQuantity.toLocaleString()],
              ["Different cards", data.distinctCards.toLocaleString()],
              ["Without a price", data.unpricedEntries.toLocaleString()],
              ["Link", data.shared ? "Shared" : "Not shared"],
            ]}
          />
          <Entries userId={userId} />
        </>
      )}
      <Imports imports={data.imports} />
      <Recorded what="this collection" />
    </div>
  );
}

function Entries({ userId }: { userId: string }) {
  const [search, setSearch] = useState("");
  const [sorting, setSorting] = useState<Sorting<AdminCollectionSort>>({ sort: "name", ascending: true });
  const [offset, setOffset] = useState(0);
  const list = { search, ...sorting, offset };
  const items = useQuery({
    queryKey: ["admin", "user-collection-items", userId, list],
    queryFn: () => adminApi.getUserCollectionItems(userId, list),
    placeholderData: keepPreviousData,
    ...ONE_LOOK,
  });
  const sort = (next: Sorting<AdminCollectionSort>) => {
    setSorting(next);
    setOffset(0);
  };
  return (
    <section aria-label="Cards" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox
          label="Search the collection"
          placeholder="Card name"
          maxLength={MAX_COLLECTION_SEARCH_CHARS}
          value={search}
          onSearch={(text) => {
            setSearch(text);
            setOffset(0);
          }}
        />
        <SortChoice columns={COLUMNS} sorting={sorting} onSort={sort} className="sm:hidden" />
      </div>
      {items.isError ? (
        <ErrorText>{items.error.message}</ErrorText>
      ) : (
        // To the sheet's edges, so the table has the width of the paper.
        <div className="-mx-4 border-y border-seam sm:-mx-6">
          <ConsoleTable
            label="Cards"
            columns={COLUMNS}
            rows={items.data?.rows ?? null}
            rowKey={(item) => `${item.cardId}-${item.setCode}-${item.collectorNumber}-${item.finish}-${item.condition}-${item.lang}`}
            sorting={sorting}
            onSort={sort}
            busy={items.isPlaceholderData}
            empty={<p className="px-6 py-6 text-muted-foreground">No card by that name.</p>}
          />
          {items.data && <Pager offset={offset} limit={ADMIN_COLLECTION_PAGE} total={items.data.total} onOffset={setOffset} />}
        </div>
      )}
    </section>
  );
}

function Imports({ imports }: { imports: AdminCollectionImport[] }) {
  if (imports.length === 0) return null;
  return (
    <section aria-labelledby="account-imports" className="flex flex-col gap-1">
      <h3 id="account-imports" className={LABEL_TITLE}>
        {imports.length === MAX_ADMIN_USER_IMPORTS ? `Newest ${MAX_ADMIN_USER_IMPORTS} imports` : "Imports"}
      </h3>
      <ul className="divide-y divide-seam">
        {imports.map((item) => {
          const abandoned = isAbandoned(item);
          return (
            <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 text-sm">
              <span>
                <span className="font-semibold">{SOURCE_APP[item.sourceApp]}</span>, {item.rowsTotal.toLocaleString()} rows{" "}
                {item.mode === "replace" ? "replaced the collection" : "merged in"}
              </span>
              <span className="text-muted-foreground">
                {abandoned ? (
                  <span className="flex items-center gap-1.5 font-semibold text-warning">
                    <TriangleAlert aria-hidden className="size-4" />
                    Never finished
                  </span>
                ) : item.status === "open" ? (
                  "In progress"
                ) : (
                  when(item.committedAt ?? item.createdAt)
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
