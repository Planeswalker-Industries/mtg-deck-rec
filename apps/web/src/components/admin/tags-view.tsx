"use client";

import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Ban } from "lucide-react";
import { cn } from "cn";
import { ADMIN_TAG_SORTS, MAX_TAG_REASON_CHARS, type AdminTag, type AdminTagSort } from "@/lib/admin/types";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { FOCAL_TITLE, FOCUS_RING } from "@/lib/constants";
import { adminApi } from "./api";
import { Board, Nothing } from "./console/board";
import { SearchBox } from "./console/fields";
import { useNotice } from "./console/notices";
import { ConsolePage } from "./console/page";
import { Facts, ListAndSheet, RecordSheet } from "./console/record-sheet";
import { ConsoleTable, Pager, SortChoice, type Column } from "./console/table";
import { useListAddress } from "./console/use-list-address";
import { useWide } from "./console/use-wide";
import { day, when } from "./format";

const TAGS_QUERY = ["admin", "tags"] as const;
/** About two screens of rows. */
const PER_PAGE = 50;
type Scope = "used" | "off" | "all";
const DEFAULTS = { sort: "card_count", ascending: false, scope: "used" } as const;
const SCOPES: readonly { value: Scope; label: string }[] = [
  { value: "used", label: "In recommendations" },
  { value: "off", label: "Switched off" },
  { value: "all", label: "Every tag" },
];
/** Specificity is 0 to 1 and only its first two places mean anything to a person reading the list. */
const SPECIFICITY_PLACES = 2;

const Off = () => (
  <span className="flex items-center gap-1.5 font-semibold text-destructive">
    <Ban aria-hidden className="size-4" />
    Switched off
  </span>
);

const COLUMNS: readonly Column<AdminTag, AdminTagSort>[] = [
  {
    key: "label",
    label: "Tag",
    sort: "label",
    render: (tag) => (
      <Link to={`/tags/${tag.id}`} className={cn(FOCUS_RING, "font-semibold text-primary")}>
        {tag.label}
      </Link>
    ),
  },
  {
    key: "cards",
    label: "Cards",
    sort: "card_count",
    figure: true,
    render: (tag) => <span className="font-mono">{tag.cardCount.toLocaleString()}</span>,
  },
  {
    key: "idf",
    label: "Specificity",
    sort: "idf",
    figure: true,
    render: (tag) => <span className="font-mono">{tag.idf.toFixed(SPECIFICITY_PLACES)}</span>,
  },
  {
    key: "state",
    label: "State",
    render: (tag) =>
      tag.disabled ? <Off /> : <span className="text-muted-foreground">{tag.isFunctional ? "In recommendations" : "Not used"}</span>,
  },
  {
    key: "off",
    label: "Switched off",
    sort: "disabled_at",
    figure: true,
    render: (tag) => (tag.disabledAt ? <time dateTime={tag.disabledAt}>{day(tag.disabledAt)}</time> : ""),
  },
  { key: "slug", label: "Slug", sort: "slug", render: (tag) => <span className="font-mono text-muted-foreground">{tag.slug}</span> },
];

/**
 * The tag kill switch. Tagger tags drive "does the same job", and some of them are trivia or plain wrong; switching one
 * off takes it out of recommendations without waiting for Tagger to change, and no tag sync undoes it.
 */
export function TagsView() {
  const navigate = useNavigate();
  const beside = useWide("split");
  const { id } = useParams();
  const { list, change, address } = useListAddress<AdminTagSort, Scope>(
    DEFAULTS,
    ADMIN_TAG_SORTS,
    SCOPES.map((s) => s.value),
  );
  const tags = useQuery({
    queryKey: [...TAGS_QUERY, list],
    queryFn: () =>
      adminApi.getTags({ ...list, functionalOnly: list.scope === "used", disabledOnly: list.scope === "off", limit: PER_PAGE }),
    placeholderData: keepPreviousData,
  });
  // A column every row of the scope would answer the same is left out.
  const useful = COLUMNS.filter((c) => (list.scope === "used" ? c.key !== "state" && c.key !== "off" : true));
  const columns = id && beside ? useful.slice(0, 4) : useful;
  return (
    <ConsolePage
      title="Tags"
      record={Boolean(id)}
      beside={<SegmentedControl label="Show" options={SCOPES} value={list.scope} onChange={(scope) => change({ scope })} />}
      tools={
        <>
          <SearchBox label="Search tags" placeholder="Tag name, slug or id" value={list.search} onSearch={(search) => change({ search })} />
          <SortChoice columns={COLUMNS} sorting={list} onSort={change} className={cn(!id && "sm:hidden")} />
        </>
      }
    >
      <ListAndSheet
        split="narrow"
        list={
          <Board flush label="Tags">
            {tags.isError ? (
              <ErrorText className="p-5">{tags.error.message}</ErrorText>
            ) : (
              <ConsoleTable
                label="Tags"
                columns={columns}
                rows={tags.data?.tags ?? null}
                rowKey={(tag) => tag.id}
                openKey={id}
                onOpen={(tag) => void navigate(`/tags/${tag.id}${address}`)}
                sorting={list}
                onSort={change}
                busy={tags.isPlaceholderData}
                empty={
                  <Nothing>
                    {list.search ? "No tag matches that here." : list.scope === "off" ? "No tag is switched off." : "No tags yet."}
                  </Nothing>
                }
              />
            )}
            {tags.data && <Pager offset={list.offset} limit={PER_PAGE} total={tags.data.total} onOffset={(offset) => change({ offset })} />}
          </Board>
        }
        sheet={id && <TagSheet key={id} id={id} onClose={() => void navigate(`/tags${address}`)} />}
      />
    </ConsolePage>
  );
}

function TagSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const query = useQuery({ queryKey: [...TAGS_QUERY, "one", id], queryFn: () => adminApi.getTag(id) });
  return (
    <RecordSheet label={query.data?.label ?? "Tag"} listName="Tags" onClose={onClose}>
      {query.isError && <ErrorText>{query.error.message}</ErrorText>}
      {query.isPending && <Skeleton className="h-64 w-full" role="status" aria-label="Loading the tag" />}
      {query.data && <TagForm key={`${query.data.disabled}-${query.data.disabledReason}`} tag={query.data} />}
    </RecordSheet>
  );
}

function TagForm({ tag }: { tag: AdminTag }) {
  const queries = useQueryClient();
  const say = useNotice();
  const [disabled, setDisabled] = useState(tag.disabled);
  const [reason, setReason] = useState(tag.disabledReason ?? "");
  const edited = disabled !== tag.disabled || (disabled && reason.trim() !== (tag.disabledReason ?? ""));
  const save = useMutation({
    mutationFn: () => adminApi.updateTag(tag.id, disabled, reason),
    onSuccess: (saved) => {
      queries.setQueryData([...TAGS_QUERY, "one", tag.id], saved);
      void queries.invalidateQueries({ queryKey: TAGS_QUERY });
      say({ text: `“${saved.label}” is ${saved.disabled ? "switched off" : "on"}.` });
    },
  });
  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="flex flex-col gap-1">
        <h2 className={FOCAL_TITLE}>{tag.label}</h2>
        {tag.description && <p>{tag.description}</p>}
      </div>
      <Facts
        columns="two"
        facts={[
          ["Cards tagged", tag.cardCount.toLocaleString()],
          ["Specificity", tag.idf.toFixed(SPECIFICITY_PLACES)],
          [
            "Slug",
            <span key="s" className="font-mono text-sm">
              {tag.slug}
            </span>,
          ],
          ["Used by", tag.isFunctional ? "Recommendations and tag lists" : "Nothing today"],
        ]}
      />
      <div className="flex items-start gap-3">
        <Switch id="tag-off" className="mt-1" checked={disabled} onCheckedChange={setDisabled} aria-describedby="tag-off-note" />
        <div>
          <Label htmlFor="tag-off">Switched off</Label>
          <p id="tag-off-note" className="text-sm text-muted-foreground">
            {tag.isFunctional
              ? "New recommendations stop using it at once; cached pages follow on their next visit. Tagger syncs keep it off."
              : "Nothing uses this tag. Switching it off keeps it out if that changes."}
          </p>
        </div>
      </div>
      {disabled && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="tag-why">Why</Label>
          <Input id="tag-why" value={reason} maxLength={MAX_TAG_REASON_CHARS} onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
      {tag.disabled && (
        <p className="text-sm text-muted-foreground">
          Switched off by {tag.disabledByEmail ?? "an account that no longer exists"}
          {tag.disabledAt && `, ${when(tag.disabledAt)}`}.
        </p>
      )}
      {save.isError && <ErrorText>{save.error.message}</ErrorText>}
      <Button type="submit" size="lg" className="self-start" disabled={!edited || save.isPending}>
        Save
      </Button>
    </form>
  );
}
