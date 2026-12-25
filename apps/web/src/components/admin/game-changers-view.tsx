"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Trash2, TriangleAlert } from "lucide-react";
import type { CardSummary } from "@mtg/core/contract";
import { MAX_SEARCH_QUERY_CHARS } from "@mtg/core/schemas";
import { cn } from "cn";
import { CardImage } from "@/components/cards/card-image";
import { Button, buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import { FOCUS_RING, NATIVE_SELECT, TEXT_LINK } from "@/lib/constants";
import type { AdminGameChanger, AdminGameChangerCategory, AdminGameChangerList } from "@/lib/admin/types";
import { adminApi } from "./api";
import { Board, Nothing } from "./console/board";
import { Confirm } from "./console/confirm";
import { SearchBox } from "./console/fields";
import { useNotice } from "./console/notices";
import { ConsolePage } from "./console/page";
import { ago } from "./format";

const QUERY = ["admin", "game-changers"] as const;
/** Two across on phones (a select and a 44 px remove button side by side), more as the board widens. */
const CARD_GRID = "grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]";
/** Each grid card renders at most about 200 px wide: `normal` is the variant for that (CardImage's rule). */
const GRID_SIZES = "(min-width: 640px) 200px, 45vw";
/** A name search needs this many letters. */
const MIN_NAME_CHARS = 2;
/** Results shown for a name. */
const RESULT_LIMIT = 8;
/** The select's first option: no category chosen yet. */
const NO_CHOICE = "";
/** The tab for cards Scryfall flags that our list leaves out. */
const SCRYFALL_ONLY = "scryfall-only";

/** A change waiting for its confirmation: the card, the category it has now (null if none) and the one it gets. */
interface PendingChange {
  card: CardSummary;
  from: string | null;
  to: string | null;
}

/**
 * Our Game Changer list, which decides `cards.game_changer` and each card's category for the bracket limits; Scryfall's
 * flag is only compared against it. A category at a time: each card can move to another or come off the list, and a
 * search adds new ones. Every change asks first and lands in the audit log.
 */
export function GameChangersView() {
  const list = useQuery({ queryKey: QUERY, queryFn: () => adminApi.getGameChangers() });
  const [tab, setTab] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [pending, setPending] = useState<PendingChange | null>(null);
  const data = list.data;
  const current = tab ?? data?.categories[0]?.key ?? null;
  const ourOnly = data?.cards.filter((c) => !c.scryfallGameChanger).length ?? 0;
  const searching = name.length >= MIN_NAME_CHARS;

  return (
    <ConsolePage
      title="Game Changers"
      tools={
        <>
          <SearchBox
            label="Card to add"
            placeholder="Add a card by name"
            maxLength={MAX_SEARCH_QUERY_CHARS}
            value={name}
            onSearch={setName}
          />
          <Link to="/audit-log?action=admin.game_changer_" className={buttonVariants({ variant: "ghost", size: "lg" })}>
            Past changes
          </Link>
        </>
      }
    >
      {list.isError && (
        <Board>
          <ErrorText>{list.error.message}</ErrorText>
        </Board>
      )}
      {list.isPending && <Skeleton className="h-96 w-full" role="status" aria-label="Loading Game Changers" />}
      {data && searching && <Found name={name} data={data} onChange={setPending} />}
      {data && !searching && (
        <Board flush label="The list">
          <div role="tablist" aria-label="Category" className="flex overflow-x-auto border-b border-foreground/20">
            {[
              ...data.categories.map((c) => ({
                key: c.key,
                label: c.name,
                count: data.cards.filter((card) => card.categoryKey === c.key).length,
              })),
              ...(data.scryfallOnly.length > 0
                ? [{ key: SCRYFALL_ONLY, label: "Only on Scryfall's", count: data.scryfallOnly.length }]
                : []),
            ].map((c) => (
              <button
                key={c.key}
                type="button"
                role="tab"
                aria-selected={c.key === current}
                onClick={() => setTab(c.key)}
                className={cn(
                  FOCUS_RING,
                  "relative flex min-h-12 shrink-0 items-center gap-2 px-4 text-sm focus-visible:-outline-offset-4 sm:px-5",
                  c.key === current
                    ? "bg-primary/10 font-semibold after:absolute after:inset-x-0 after:bottom-0 after:h-0.75 after:bg-primary"
                    : "text-primary hover:bg-primary/5",
                )}
              >
                {c.label}
                <span className="font-mono font-normal text-muted-foreground">{c.count}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-4 p-4 sm:p-5">
            {(ourOnly > 0 || data.scryfallOnly.length > 0) && (
              <p className="flex items-start gap-2 text-sm">
                <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
                <span>
                  {data.cards.length} on our list. It differs from Scryfall&apos;s: {ourOnly} only on ours, {data.scryfallOnly.length} only
                  on theirs.
                  {current === SCRYFALL_ONLY &&
                    (data.cards.length > 0
                      ? " These count as ordinary cards until one is added."
                      : " Until Wizards' list is imported (cli import:game-changers), these count as Game Changers and edits here are refused.")}
                </span>
              </p>
            )}
            <Cards data={data} current={current} onChange={setPending} />
          </div>
        </Board>
      )}
      {data && pending && <ConfirmChange change={pending} categories={data.categories} onClose={() => setPending(null)} />}
    </ConsolePage>
  );
}

function Cards({
  data,
  current,
  onChange,
}: {
  data: AdminGameChangerList;
  current: string | null;
  onChange: (change: PendingChange) => void;
}) {
  if (current === SCRYFALL_ONLY) {
    return (
      <ul aria-label="Only on Scryfall's list" className={CARD_GRID}>
        {data.scryfallOnly.map((card) => (
          <li key={card.id} className="flex min-w-0 flex-col gap-1.5">
            <CardImage card={card} variant="normal" alt="" sizes={GRID_SIZES} />
            <span className="line-clamp-2 text-sm leading-tight font-semibold">{displayName(card)}</span>
            <CategorySelect card={card} current={null} categories={data.categories} onChange={onChange} />
          </li>
        ))}
      </ul>
    );
  }
  const cards = data.cards.filter((c) => c.categoryKey === current);
  if (cards.length === 0) return <p className="py-4 text-muted-foreground">No cards in this category. Add one by name above.</p>;
  return (
    <ul aria-label="Cards" className={CARD_GRID}>
      {cards.map((entry) => (
        <ListedCard key={entry.card.id} entry={entry} categories={data.categories} onChange={onChange} />
      ))}
    </ul>
  );
}

/** One card on the list: its image, name, where the entry came from, its category and Remove. */
function ListedCard({
  entry,
  categories,
  onChange,
}: {
  entry: AdminGameChanger;
  categories: AdminGameChangerCategory[];
  onChange: (change: PendingChange) => void;
}) {
  const name = displayName(entry.card);
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <CardImage card={entry.card} variant="normal" alt="" sizes={GRID_SIZES} />
      <span className="line-clamp-2 text-sm leading-tight font-semibold">{name}</span>
      {!entry.scryfallGameChanger && (
        <span className="flex items-center gap-1 text-xs text-warning">
          <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
          Only on our list
        </span>
      )}
      <span className="text-xs text-muted-foreground">
        {entry.sourceUrl ? (
          <a href={entry.sourceUrl} target="_blank" rel="noreferrer" className={TEXT_LINK}>
            Wizards&apos; list
          </a>
        ) : (
          (entry.updatedByEmail ?? "An admin")
        )}
        , {ago(entry.updatedAt)}
      </span>
      <div className="mt-auto flex items-center gap-1">
        <CategorySelect card={entry.card} current={entry.categoryKey} categories={categories} onChange={onChange} />
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={`Remove ${name} from the list`}
          className="text-destructive hover:bg-destructive/10"
          onClick={() => onChange({ card: entry.card, from: entry.categoryKey, to: null })}
        >
          <Trash2 aria-hidden />
        </Button>
      </div>
    </li>
  );
}

/** The category a card is in, or "Add as…" for one that isn't. Choosing asks for confirmation before anything saves. */
function CategorySelect({
  card,
  current,
  categories,
  onChange,
}: {
  card: CardSummary;
  current: string | null;
  categories: AdminGameChangerCategory[];
  onChange: (change: PendingChange) => void;
}) {
  return (
    <select
      aria-label={current ? `Category of ${displayName(card)}` : `Add ${displayName(card)} as`}
      value={current ?? NO_CHOICE}
      onChange={(e) => {
        if (e.target.value !== NO_CHOICE) onChange({ card, from: current, to: e.target.value });
      }}
      className={cn(NATIVE_SELECT, "min-w-0 flex-1")}
    >
      {!current && <option value={NO_CHOICE}>Add as…</option>}
      {categories.map((c) => (
        <option key={c.key} value={c.key}>
          {c.name}
        </option>
      ))}
    </select>
  );
}

/** Cards by a name, to add. One already on the list says where instead. */
function Found({ name, data, onChange }: { name: string; data: AdminGameChangerList; onChange: (change: PendingChange) => void }) {
  const found = useQuery({
    queryKey: ["admin", "card-search", name],
    queryFn: async () => {
      const result = await getApis().catalog.searchCards({ q: name, limit: RESULT_LIMIT });
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    },
  });
  const listed = new Map(data.cards.map((c) => [c.card.id, c.categoryKey]));
  return (
    <Board flush title={`Cards named “${name}”`}>
      {found.isPending && <Skeleton className="m-5 h-40" role="status" aria-label="Searching" />}
      {found.isError && <ErrorText className="p-5">{found.error.message}</ErrorText>}
      {found.data?.length === 0 && <Nothing>No card by that name.</Nothing>}
      <ul aria-label="Cards found" className="divide-y divide-seam">
        {found.data?.map((card) => {
          const category = listed.get(card.id);
          return (
            <li key={card.id} className="flex items-center gap-4 px-4 py-2 sm:px-5">
              <CardImage card={card} variant="small" alt="" sizes="48px" className="w-12 shrink-0" />
              <span className="min-w-0 flex-1 font-semibold">{displayName(card)}</span>
              {category ? (
                <span className="text-sm text-muted-foreground">
                  In {data.categories.find((c) => c.key === category)?.name ?? category}
                </span>
              ) : (
                <div className="flex w-40 shrink-0">
                  <CategorySelect card={card} current={null} categories={data.categories} onChange={onChange} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Board>
  );
}

/** Says what a change does and saves it on confirmation. */
function ConfirmChange({
  change,
  categories,
  onClose,
}: {
  change: PendingChange;
  categories: AdminGameChangerCategory[];
  onClose: () => void;
}) {
  const queries = useQueryClient();
  const say = useNotice();
  const nameOf = (key: string) => categories.find((c) => c.key === key)?.name ?? key;
  const card = displayName(change.card);
  const verb = change.to === null ? "Remove" : change.from === null ? "Add" : "Move";
  const done = change.to === null ? `${card} is off the list.` : `${card} is in ${nameOf(change.to)}.`;
  const save = useMutation({
    mutationFn: () => adminApi.setGameChanger({ cardId: change.card.id, category: change.to }),
    onSuccess: () => {
      onClose();
      say({ text: done });
      void queries.invalidateQueries({ queryKey: QUERY });
    },
  });
  const what =
    change.to === null
      ? `It stops counting as a Game Changer (now in ${nameOf(change.from ?? "")}).`
      : change.from === null
        ? `It becomes a Game Changer in ${nameOf(change.to)}.`
        : `From ${nameOf(change.from)} to ${nameOf(change.to)}.`;
  return (
    <Confirm
      open
      onClose={onClose}
      title={`${verb} ${card}?`}
      description={`${what} Builds follow within a minute; deck checks and card search when the search index next syncs.`}
      action={verb}
      destructive={change.to === null}
      pending={save.isPending}
      error={save.error?.message}
      onConfirm={() => save.mutate()}
    />
  );
}
