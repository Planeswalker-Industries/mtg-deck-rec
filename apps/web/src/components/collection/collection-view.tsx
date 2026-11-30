"use client";

import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import type { CardSet } from "@mtg/core/contract";
import {
  COLLECTION_GROUP_LABELS,
  COLLECTION_GROUPS,
  collectionGroup,
  majorSetsNewestFirst,
  matchesSet,
  type CollectionGroup,
  type SetFilter,
} from "@mtg/core/collection";
import { sortCards } from "@mtg/core/journey";
import { cn } from "cn";
import { CardFilters, EMPTY_CARD_FILTERS, hasCardFilters, matchesCardFilters, type CardFilterValue } from "@/components/cards/card-filters";
import { CardPlate } from "@/components/cards/card-plate";
import { CollapsibleGroup } from "@/components/cards/collapsible-group";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { useCardSort, useDeckView } from "@/components/decks/deck-view";
import { Button, buttonVariants } from "@/components/ui/button";
import { PageHero } from "@/components/ui/page-hero";
import { PageTour } from "@/components/tour/page-tour";
import { COLLECTION_VISTA } from "@/lib/landing-art";
import { ProgressBar } from "@/components/ui/progress-bar";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { displayName } from "@/lib/cards";
import { AddToCollection, EditableCards } from "./collection-edit";
import { CollectionSharingControl } from "./collection-sharing";
import { useCollectionEditor } from "./use-collection-editor";
import { useCollectionView, useSharedCollectionView, type CollectionViewItem } from "./use-collection-view";
import { ErrorText } from "@/components/ui/error-text";

/** Each part of the page is its own sheet on the wood, edge to edge on phones (no paper on paper). */
const COLLECTION_SHEET = "sheet flex flex-col gap-4 p-4 max-sm:-mx-4 sm:p-6";

const ALL_SETS = "all";
const OTHER_SETS = "other";
const SET_PREFIX = "set:";

const count = (n: number) => n.toLocaleString("en-US");

function toSetFilter(value: string): SetFilter {
  if (value === OTHER_SETS) return { kind: "other" };
  if (value.startsWith(SET_PREFIX)) return { kind: "set", code: value.slice(SET_PREFIX.length) };
  return { kind: "all" };
}

export function CollectionView() {
  const view = useCollectionView();

  return (
    <div className="flex flex-col gap-5">
      {view.status === "loading" && (
        <div className={COLLECTION_SHEET}>
          <Heading />
          <div className="flex max-w-md flex-col gap-1.5" aria-live="polite">
            <p className="text-sm tabular-nums">
              {view.total === 0 ? "Loading your collection…" : `Loading your collection: ${count(view.loaded)} of ${count(view.total)} cards`}
            </p>
            <ProgressBar value={view.total === 0 ? 0 : Math.round((view.loaded / view.total) * 100)} label="Loading your collection" />
          </div>
        </div>
      )}
      {view.status === "error" && (
        <div className={COLLECTION_SHEET}>
          <Heading />
          <ErrorText>{view.message}</ErrorText>
        </div>
      )}
      {view.status === "none" && (
        <EmptyView signedIn={view.signedIn} />
      )}
      {view.status === "ready" && <ReadyView items={view.items} sets={view.sets} where={view.where} />}
    </div>
  );
}

function EmptyView({ signedIn }: { signedIn: boolean }) {
  const [adding, setAdding] = useState(false);
  const editor = useCollectionEditor([], signedIn ? "account" : "browser", true);
  return (
    <>
      <PageHero
        id="collection-heading"
        heading="My collection"
        aside="Start with what's on the table."
        vista={COLLECTION_VISTA}
        intro={
          <p>
            With your cards here, the deck tool builds decks from them, fits lists you find online to them, and puts the
            cards you own first. It stays in this browser until you sign in.
          </p>
        }
      >
        <div className="flex flex-col items-start gap-3">
          <h2 className="font-heading text-xl font-semibold tracking-tight">No collection yet</h2>
          <p className="text-muted-foreground">
            Start with a few cards by name, or import an export from ManaBox, Moxfield, Archidekt or TCGplayer.
          </p>
          <div className="flex flex-wrap gap-2">
            <Link href="/collection/import" data-tour="collection.import" className={buttonVariants({ size: "lg", className: "lit" })}>
              Import your collection
            </Link>
            <Button type="button" size="lg" variant="outline" aria-expanded={adding} onClick={() => setAdding(true)}>
              Add cards by name
            </Button>
          </div>
        </div>
      </PageHero>
      <PageTour id="collection" />
      {adding && (
        <div className={COLLECTION_SHEET}>
          {editor.error ? (
            <ErrorText>{editor.error}</ErrorText>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {editor.saving ? "Saving…" : "Your collection starts when you add your first card."}
            </p>
          )}
          <AddToCollection editor={editor} />
        </div>
      )}
    </>
  );
}

function Heading({ children = "My collection" }: { children?: ReactNode }) {
  return <h1 className="font-heading text-2xl leading-none font-semibold tracking-tight">{children}</h1>;
}

/** Someone's shared collection, read-only: the same filters and grid as the owner's, without editing or importing. */
export function SharedCollectionView({ code }: { code: string }) {
  const view = useSharedCollectionView(code);
  const heading = view.status === "ready" && view.displayName ? `${view.displayName}'s collection` : "Shared collection";

  return (
    <div className="flex flex-col gap-5">
      {view.status === "loading" && (
        <div className={COLLECTION_SHEET}>
          <Heading>{heading}</Heading>
          <div className="flex max-w-md flex-col gap-1.5" aria-live="polite">
            <p className="text-sm tabular-nums">
              {view.total === 0 ? "Loading the collection…" : `Loading the collection: ${count(view.loaded)} of ${count(view.total)} cards`}
            </p>
            <ProgressBar value={view.total === 0 ? 0 : Math.round((view.loaded / view.total) * 100)} label="Loading the collection" />
          </div>
        </div>
      )}
      {view.status === "error" && (
        <div className={COLLECTION_SHEET}>
          <Heading>{heading}</Heading>
          <ErrorText>{view.message}</ErrorText>
        </div>
      )}
      {view.status === "ready" && (
        <CollectionBrowser
          items={view.items}
          sets={view.sets}
          owner={false}
          header={
            <div>
              <Heading>{heading}</Heading>
              <p className="mt-2 text-muted-foreground tabular-nums">
                {count(view.items.length)} different cards, {count(view.items.reduce((n, i) => n + i.quantity, 0))} copies.
              </p>
            </div>
          }
        />
      )}
    </div>
  );
}

function ReadyView({ items: loaded, sets, where }: { items: CollectionViewItem[]; sets: CardSet[]; where: "browser" | "account" }) {
  const editor = useCollectionEditor(loaded, where);
  const items = editor.items;
  const [editing, setEditing] = useState(false);
  const copies = items.reduce((n, i) => n + i.quantity, 0);

  return (
    <CollectionBrowser
      items={items}
      sets={sets}
      owner
      header={
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <Heading />
              <p className="mt-2 text-muted-foreground tabular-nums">
                {count(items.length)} different cards, {count(copies)} copies.{" "}
                {where === "account" ? "Saved to your account." : "Saved in this browser."}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant={editing ? "default" : "outline"} aria-pressed={editing} onClick={() => setEditing(!editing)}>
                {editing ? "Done editing" : "Edit collection"}
              </Button>
              <Link href="/collection/import" className={buttonVariants({ variant: "outline" })}>
                Import
              </Link>
              <Link href="/deck" className={buttonVariants()}>
                Use in the deck tool
              </Link>
            </div>
          </div>
          <CollectionSharingControl where={where} />

          {editing && (
            <div className="flex flex-col gap-3 border-t border-seam pt-4">
              {editor.error ? (
                <ErrorText>{editor.error}</ErrorText>
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  {editor.saving ? "Saving…" : "Changes save as you make them."}
                </p>
              )}
              <AddToCollection editor={editor} />
            </div>
          )}
        </>
      }
      editableCards={editing ? (label, groupItems) => <EditableCards label={label} items={groupItems} editor={editor} /> : undefined}
    />
  );
}

/**
 * A collection's filters and card groups. `owner` words it as the visitor's own; `editableCards`, while editing,
 * replaces each group's grid.
 */
function CollectionBrowser({
  items,
  sets,
  owner,
  header,
  editableCards,
}: {
  items: CollectionViewItem[];
  sets: CardSet[];
  owner: boolean;
  header: ReactNode;
  editableCards?: ((label: string, items: CollectionViewItem[]) => ReactNode) | undefined;
}) {
  const whose = owner ? "your" : "this";
  const [filters, setFilters] = useState<CardFilterValue>(EMPTY_CARD_FILTERS);
  const deferredQuery = useDeferredValue(filters.query);
  const [setValue, setSetValue] = useState(ALL_SETS);
  const [collapsed, setCollapsed] = useState<ReadonlySet<CollectionGroup>>(new Set());
  const [view, setView] = useDeckView("collection");
  const [sort, setSort] = useCardSort("collection");

  const majorSets = useMemo(() => majorSetsNewestFirst(sets), [sets]);
  const majorCodes = useMemo(() => new Set(majorSets.map((s) => s.code)), [majorSets]);
  const hasOtherSets = useMemo(() => items.some((i) => i.setCodes.some((code) => !majorCodes.has(code))), [items, majorCodes]);

  const groups = useMemo(() => {
    const setFilter = toSetFilter(setValue);
    const matching = { ...filters, query: deferredQuery };
    const byGroup = new Map<CollectionGroup, CollectionViewItem[]>();
    for (const item of items) {
      if (!matchesSet(item.setCodes, setFilter, majorCodes)) continue;
      if (!matchesCardFilters(item.card, displayName(item.card), item.tags, matching)) continue;
      const group = collectionGroup(item.card.typeLine);
      const inGroup = byGroup.get(group);
      if (inGroup) inGroup.push(item);
      else byGroup.set(group, [item]);
    }
    return COLLECTION_GROUPS.flatMap((group) => {
      const inGroup = byGroup.get(group);
      return inGroup ? [{ group, items: sortCards(inGroup, sort, (item) => item.card) }] : [];
    });
  }, [items, filters, setValue, majorCodes, deferredQuery, sort]);

  const shown = groups.reduce((n, g) => n + g.items.length, 0);
  const filtering = hasCardFilters(filters) || setValue !== ALL_SETS;

  function clearFilters() {
    setFilters(EMPTY_CARD_FILTERS);
    setSetValue(ALL_SETS);
  }

  function toggleGroup(group: CollectionGroup) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  }

  return (
    <>
      <div className={COLLECTION_SHEET}>{header}</div>

      <CardFilters
        label={`Filter ${whose} collection`}
        searchLabel={`Search ${whose} collection by card name or what it does`}
        value={filters}
        onChange={setFilters}
        shown={shown}
        total={items.length}
        filtering={filtering}
        onClear={clearFilters}
        sort={sort}
        onSortChange={setSort}
        view={view}
        // Editing shows its own card tiles, so the choice waits until Done editing.
        onViewChange={editableCards ? undefined : setView}
        slot={
          <Select value={setValue} onValueChange={setSetValue}>
            <SelectTrigger aria-label="Set" className="w-full sm:w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_SETS}>All sets</SelectItem>
              {majorSets.length > 0 && <SelectSeparator />}
              {majorSets.map((s) => (
                <SelectItem key={s.code} value={`${SET_PREFIX}${s.code}`}>
                  {s.name}
                </SelectItem>
              ))}
              {hasOtherSets && (
                <>
                  <SelectSeparator />
                  <SelectItem value={OTHER_SETS}>Promos, Secret Lair and other printings</SelectItem>
                </>
              )}
            </SelectContent>
          </Select>
        }
      />

      {groups.length === 0 ? (
        <div className={cn(COLLECTION_SHEET, "items-start gap-2")}>
          <p>No cards in {whose} collection match those filters.</p>
          <Button type="button" variant="outline" onClick={clearFilters}>
            Clear filters
          </Button>
        </div>
      ) : (
        groups.map(({ group, items: groupItems }) => (
          <CollapsibleGroup
            key={group}
            id={`collection-${group}`}
            label={COLLECTION_GROUP_LABELS[group]}
            count={count(groupItems.length)}
            open={!collapsed.has(group)}
            onToggle={() => toggleGroup(group)}
          >
            {editableCards ? (
              editableCards(COLLECTION_GROUP_LABELS[group], groupItems)
            ) : view === "plates" ? (
              <ul aria-label={COLLECTION_GROUP_LABELS[group]} className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {groupItems.map((item) => (
                  <CardPlate key={item.card.id} card={item.card} quantity={item.quantity} />
                ))}
              </ul>
            ) : (
              <PocketGrid
                zoomable
                label={COLLECTION_GROUP_LABELS[group]}
                items={groupItems.map((item) => ({
                  card: item.card,
                  href: `/card/${item.card.slug}`,
                  caption: item.quantity > 1 ? <span className="font-mono text-muted-foreground">×{item.quantity}</span> : undefined,
                }))}
              />
            )}
          </CollapsibleGroup>
        ))
      )}
    </>
  );
}
