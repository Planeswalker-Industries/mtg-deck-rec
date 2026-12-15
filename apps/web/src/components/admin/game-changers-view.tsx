"use client";

import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import { Link as RouterLink } from "react-router-dom";
import { Search, Trash2, TriangleAlert } from "lucide-react";
import type { CardSummary } from "@mtg/core/contract";
import { MAX_SEARCH_QUERY_CHARS } from "@mtg/core/schemas";
import { cn } from "cn";
import { CardImage } from "@/components/cards/card-image";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import { NATIVE_SELECT, SUBSECTION_TITLE, TEXT_LINK } from "@/lib/constants";
import type { AdminGameChanger, AdminGameChangerCategory, AdminGameChangerList } from "@/lib/admin/types";
import type { AdminDataProvider } from "./data-provider";
import { ago } from "./format";

const QUERY_KEY = ["admin", "game-changers"] as const;
const SECTION = "flex min-w-0 flex-col gap-3 border-t border-seam pt-4 first:border-t-0 first:pt-0";
/** Two across on phones (a select and a 44 px remove button side by side), more as the screen widens. */
const CARD_GRID = "grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-4 lg:grid-cols-6";
/** Each grid card renders at most about 160 px wide: `normal` is the variant for that (CardImage's rule). */
const GRID_SIZES = "(min-width: 1024px) 160px, (min-width: 640px) 22vw, 45vw";
/** Search results are 48 px thumbnails: `small` covers that. */
const THUMB = "w-12 shrink-0";
/** Placeholder blocks while the list loads. */
const SKELETON_SECTIONS = 3;
/** Typing waits this long before searching, so a word is one request rather than one per letter. */
const SEARCH_DEBOUNCE_MS = 250;
/** A name search needs this many letters. */
const MIN_NAME_CHARS = 2;
/** Results shown for a name. */
const RESULT_LIMIT = 8;
/** The select's first option: no category chosen yet. */
const NO_CHOICE = "";
/** 44 px on phones (the touch minimum); red at rest, because it removes. */
const REMOVE_BUTTON = cn(buttonVariants({ variant: "ghost", size: "icon" }), "max-sm:size-11 text-destructive hover:bg-destructive/10");

/** A change waiting for its confirmation: the card, the category it has now (null if none) and the one it gets. */
interface PendingChange {
  card: CardSummary;
  from: string | null;
  to: string | null;
}

/**
 * Game Changers: our list, which decides `cards.game_changer` and each card's category for the bracket limits.
 * Scryfall's flag is only compared against it. Cards are grouped by category; each can move to another category or come
 * off the list, and a search adds new ones. Every change asks first, and lands in the audit log.
 */
export function GameChangersView() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const list = useQuery({ queryKey: QUERY_KEY, queryFn: () => dataProvider.getGameChangers() });
  const [pending, setPending] = useState<PendingChange | null>(null);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Game Changers" />
      <p className="max-w-prose text-sm text-muted-foreground">
        This list decides which cards are Game Changers and which category each counts against. Scryfall&apos;s flag is only compared with
        it. Every change is in the{" "}
        <RouterLink to="/audit-log?action=admin.game_changer_" className={TEXT_LINK}>
          audit log
        </RouterLink>
        . Builds follow at once on this server and within a minute on the others. Deck checks and card search read whether a card is a Game
        Changer from the search index, so they follow when it next syncs.
      </p>
      {list.isError && <ErrorText>{list.error.message}</ErrorText>}
      {list.isPending && (
        <div className="flex flex-col gap-4" role="status" aria-label="Loading Game Changers">
          {Array.from({ length: SKELETON_SECTIONS }, (_, i) => (
            <Skeleton key={i} className="h-40 w-full" />
          ))}
        </div>
      )}
      {list.data && <GameChangerSections data={list.data} onChange={setPending} />}
      {list.data && pending && <ConfirmChange change={pending} categories={list.data.categories} onClose={() => setPending(null)} />}
    </div>
  );
}

function GameChangerSections({ data, onChange }: { data: AdminGameChangerList; onChange: (change: PendingChange) => void }) {
  const byCategory = useMemo(() => {
    const groups = new Map<string, AdminGameChanger[]>(data.categories.map((c) => [c.key, []]));
    for (const entry of data.cards) groups.get(entry.categoryKey)?.push(entry);
    return groups;
  }, [data]);
  const onList = useMemo(() => new Map(data.cards.map((c) => [c.card.id, c.categoryKey])), [data]);
  const ourOnly = data.cards.filter((c) => !c.scryfallGameChanger).length;

  return (
    <>
      <section aria-labelledby="gc-summary" className={SECTION}>
        <h2 id="gc-summary" className="sr-only">
          Summary
        </h2>
        <p className="text-sm">
          <span className="font-mono">{data.cards.length}</span> Game Changers in {data.categories.length} categories.
        </p>
        {(ourOnly > 0 || data.scryfallOnly.length > 0) && (
          <p className="flex items-start gap-1.5 text-sm">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>
              <span className="font-semibold text-warning">Differs from Scryfall:</span> {ourOnly} on our list only,{" "}
              {data.scryfallOnly.length} flagged by Scryfall only.
            </span>
          </p>
        )}
        <AddCard categories={data.categories} onList={onList} onChange={onChange} />
      </section>

      {data.categories.map((category) => {
        const cards = byCategory.get(category.key) ?? [];
        const headingId = `gc-${category.key}`;
        return (
          <section key={category.key} aria-labelledby={headingId} className={SECTION}>
            <h2 id={headingId} className={SUBSECTION_TITLE}>
              {category.name} <span className="font-mono text-base font-normal text-muted-foreground">{cards.length}</span>
            </h2>
            {cards.length === 0 ? (
              <p className="text-sm text-muted-foreground">No cards.</p>
            ) : (
              <ul aria-labelledby={headingId} className={CARD_GRID}>
                {cards.map((entry) => (
                  <ListedCard key={entry.card.id} entry={entry} categories={data.categories} onChange={onChange} />
                ))}
              </ul>
            )}
          </section>
        );
      })}

      {data.scryfallOnly.length > 0 && (
        <section aria-labelledby="gc-scryfall-only" className={SECTION}>
          <h2 id="gc-scryfall-only" className={SUBSECTION_TITLE}>
            Flagged by Scryfall, not on our list{" "}
            <span className="font-mono text-base font-normal text-muted-foreground">{data.scryfallOnly.length}</span>
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            {data.cards.length > 0
              ? "These count as ordinary cards until one is added here."
              : "Until Wizards' list is imported (cli import:game-changers), these count as Game Changers, as Scryfall flags them, and edits here are refused."}
          </p>
          <ul aria-labelledby="gc-scryfall-only" className={CARD_GRID}>
            {data.scryfallOnly.map((card) => (
              <li key={card.id} className="flex min-w-0 flex-col gap-1.5">
                <CardImage card={card} variant="normal" alt="" sizes={GRID_SIZES} />
                <span className="line-clamp-2 text-sm leading-tight font-semibold">{displayName(card)}</span>
                <CategorySelect card={card} current={null} categories={data.categories} onChange={onChange} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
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
          Not flagged by Scryfall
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
      <div className="flex items-center gap-1">
        <CategorySelect card={entry.card} current={entry.categoryKey} categories={categories} onChange={onChange} />
        <button
          type="button"
          aria-label={`Remove ${name} from the list`}
          className={REMOVE_BUTTON}
          onClick={() => onChange({ card: entry.card, from: entry.categoryKey, to: null })}
        >
          <Trash2 aria-hidden className="size-4" />
        </button>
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

/** Finds a card by name to add. A card already on the list shows its category instead. */
function AddCard({
  categories,
  onList,
  onChange,
}: {
  categories: AdminGameChangerCategory[];
  onList: Map<number, string>;
  onChange: (change: PendingChange) => void;
}) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<CardSummary[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const request = useRef(0);
  const nameOf = (key: string) => categories.find((c) => c.key === key)?.name ?? key;

  function change(value: string) {
    setText(value);
    if (timer.current) clearTimeout(timer.current);
    const name = value.trim();
    if (name.length < MIN_NAME_CHARS) {
      request.current++;
      setResults(null);
      setMessage(null);
      return;
    }
    timer.current = setTimeout(async () => {
      const id = ++request.current;
      const r = await getApis().catalog.searchCards({ q: name, limit: RESULT_LIMIT });
      if (id !== request.current) return;
      if (r.ok) {
        setResults(r.data);
        setMessage(r.data.length === 0 ? "No card by that name." : null);
      } else {
        setResults(null);
        setMessage(r.error.message);
      }
    }, SEARCH_DEBOUNCE_MS);
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="relative max-w-md">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          aria-label="Card to add"
          placeholder="Add a card by name"
          value={text}
          onChange={(e) => change(e.target.value)}
          maxLength={MAX_SEARCH_QUERY_CHARS}
          className="pl-9 text-base sm:text-sm"
        />
      </div>
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
      {results && results.length > 0 && (
        <ul aria-label="Cards found" className="flex max-w-md flex-col divide-y divide-seam">
          {results.map((card) => {
            const listed = onList.get(card.id);
            return (
              <li key={card.id} className="flex items-center gap-3 py-2">
                <CardImage card={card} variant="small" alt="" sizes="48px" className={THUMB} />
                <span className="min-w-0 flex-1 text-sm font-semibold">{displayName(card)}</span>
                {listed ? (
                  <span className="text-sm text-muted-foreground">In {nameOf(listed)}</span>
                ) : (
                  <div className="flex w-36 shrink-0">
                    <CategorySelect card={card} current={null} categories={categories} onChange={onChange} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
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
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const nameOf = (key: string) => categories.find((c) => c.key === key)?.name ?? key;
  const card = displayName(change.card);
  const save = useMutation({
    mutationFn: () => dataProvider.setGameChanger({ cardId: change.card.id, category: change.to }),
    onSuccess: () => {
      onClose();
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  const title = change.to === null ? `Remove ${card}?` : change.from === null ? `Add ${card}?` : `Move ${card}?`;
  const description =
    change.to === null
      ? `It stops counting as a Game Changer (now in ${nameOf(change.from ?? "")}).`
      : change.from === null
        ? `It becomes a Game Changer in ${nameOf(change.to)}.`
        : `From ${nameOf(change.from)} to ${nameOf(change.to)}.`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description} Builds follow within a minute; deck checks when the search index next syncs.</DialogDescription>
        </DialogHeader>
        {save.isError && <ErrorText>{save.error.message}</ErrorText>}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant={change.to === null ? "destructive" : "default"}
            disabled={save.isPending}
            onClick={() => save.mutate()}
          >
            {change.to === null ? "Remove" : change.from === null ? "Add" : "Move"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
