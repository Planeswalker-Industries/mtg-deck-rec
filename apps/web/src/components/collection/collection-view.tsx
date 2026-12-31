"use client";

import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { cn } from "cn";
import type { CardSet, CollectionArt, CollectionTokenEntry, Finish, PrintingChoice } from "@mtg/core/contract";
import {
  cardSearchText,
  COLLECTION_GROUP_LABELS,
  COLLECTION_GROUPS,
  collectionGroup,
  majorSetsNewestFirst,
  matchesSearchText,
  matchesSet,
  type CollectionGroup,
  type SetFilter,
} from "@mtg/core/collection";
import { sortCards } from "@mtg/core/journey";
import { CardFilters, EMPTY_CARD_FILTERS, hasCardFilters, matchesCardFilters, type CardFilterValue } from "@/components/cards/card-filters";
import { CardPlate } from "@/components/cards/card-plate";
import { PlateScope, usePlateMotionBusy } from "@/components/cards/plate-scope";
import { usePlatePresence } from "@/components/cards/use-plate-presence";
import { FIRST_SCREEN_PLATES, FIRST_SCREEN_POCKETS, PlateInFrames } from "@/components/cards/plate-in-frames";
import { useKeyedCallback } from "@/components/cards/use-keyed-callback";
import type { ZoomPrintings } from "@/components/cards/card-zoom";
import { CollapsibleGroup } from "@/components/cards/collapsible-group";
import { replayFoilSweeps } from "@/components/cards/foil-card";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { useCardSort, useDeckView } from "@/components/decks/deck-view";
import { Button } from "@/components/ui/button";
import { PageHero } from "@/components/ui/page-hero";
import { PageLoading } from "@/components/ui/page-loading";
import { COLLECTION_VISTA } from "@/lib/landing-art";
import { ProgressBar } from "@/components/ui/progress-bar";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatUsd } from "@/lib/format";
import { AddToCollection, EditableCards } from "./collection-edit";
import { CollectionHeader, CollectionOwnerActions, CollectionSettings, saveCollectionArt } from "./collection-header";
import { matchingCopies, printingLabel, withPrinting, zoomPrintings, type CollectionViewItem } from "./collection-item";
import { RecentDecksReady } from "./recent-decks-drawer";
import { useCollectionSharing } from "./collection-sharing";
import { CollectionToast } from "./collection-toast";
import { CollectionTokens } from "./collection-tokens";
import { FinishLabel } from "./finish-label";
import { useCollectionEditor } from "./use-collection-editor";
import { useTokenEditor, type TokenEditor } from "./use-token-editor";
import { useCollectionView, useSharedCollectionView } from "./use-collection-view";
import { ErrorText } from "@/components/ui/error-text";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Alert } from "@/components/ui/alert";
import { SearchNotes } from "@/components/search/search-codes";
import { useCodeSearch } from "@/components/search/use-code-search";
import {
  BROWSER_COLLECTION_DAYS,
  PAGE_TITLE,
  PLATE_COLUMNS,
  SEAL_BUTTON,
  SEAL_OUTLINE_BUTTON,
  SECTION_TITLE,
  TEXT_LINK,
} from "@/lib/constants";

const ALL_SETS = "all";
const OTHER_SETS = "other";
const SET_PREFIX = "set:";

/** The groups a page can fold: the cards' and, after them, the tokens'. */
type PageGroup = CollectionGroup | "tokens";

const count = (n: number) => n.toLocaleString("en-US");

/** The empty collection's cards: one list for every render, since the editor reloads when its list changes. */
const NO_ITEMS: CollectionViewItem[] = [];

function toSetFilter(value: string): SetFilter {
  if (value === OTHER_SETS) return { kind: "other" };
  if (value.startsWith(SET_PREFIX)) return { kind: "set", code: value.slice(SET_PREFIX.length) };
  return { kind: "all" };
}

/** `top`: what sits above the collection under the header (the Recent decks bar), told when the collection has loaded. */
export function CollectionView({ top }: { top?: ReactNode }) {
  const view = useCollectionView();

  return (
    <div className={SHEET_STACK}>
      <RecentDecksReady value={view.status !== "loading"}>{top}</RecentDecksReady>
      {view.status === "loading" && (
        <PageLoading shape="grid" label="Loading your collection" view="collection">
          <LoadProgress loaded={view.loaded} total={view.total} />
        </PageLoading>
      )}
      {view.status === "error" && (
        <Sheet as="div" className="flex flex-col gap-4">
          <Heading />
          <ErrorText>{view.message}</ErrorText>
          {view.retry && (
            <Button type="button" size="lg" variant="outline" className="self-start" onClick={view.retry}>
              Try again
            </Button>
          )}
        </Sheet>
      )}
      {view.status === "none" && <EmptyView signedIn={view.signedIn} />}
      {view.status === "ready" && (
        <ReadyView
          items={view.items}
          sets={view.sets}
          where={view.where}
          art={view.art}
          tokens={view.tokens}
          tokensProblem={view.tokensProblem}
        />
      )}
    </div>
  );
}

function EmptyView({ signedIn }: { signedIn: boolean }) {
  const [adding, setAdding] = useState(false);
  const editor = useCollectionEditor(NO_ITEMS, signedIn ? "account" : "browser", true);
  return (
    <>
      <PageHero
        id="collection-heading"
        heading="My collection"
        vista={COLLECTION_VISTA}
        slimArt
        landscapeArt
        intro={
          !signedIn && (
            <p className="text-sm">
              Your cards stay in this browser for {BROWSER_COLLECTION_DAYS} days.{" "}
              <Link href="/sign-in?next=/collection" className={TEXT_LINK}>
                Sign in
              </Link>{" "}
              to keep them.
            </p>
          )
        }
      >
        <div className="flex flex-col items-start gap-3">
          <h2 className={SECTION_TITLE}>No collection yet</h2>
          <div className="flex flex-wrap gap-3 max-sm:self-stretch">
            <Link href="/collection/import" className={cn(SEAL_BUTTON, "max-sm:w-full")}>
              Import your collection
            </Link>
            <button
              type="button"
              className={cn(SEAL_OUTLINE_BUTTON, "max-sm:w-full")}
              aria-expanded={adding}
              onClick={() => setAdding(true)}
            >
              Add cards by name
            </button>
          </div>
        </div>
      </PageHero>
      {adding && (
        <Sheet as="div" className="flex flex-col gap-4">
          <AddToCollection editor={editor} />
        </Sheet>
      )}
      <CollectionToast notice={editor.notice} onDismiss={editor.dismissNotice} />
    </>
  );
}

/** A collection load's count and bar, under the shuffle's label once the size is known. */
function LoadProgress({ loaded, total }: { loaded: number; total: number }) {
  if (total === 0) return null;
  return (
    <>
      <p className="tabular-nums">
        {count(loaded)} of {count(total)} cards
      </p>
      <ProgressBar value={Math.round((loaded / total) * 100)} label="Cards loaded" className="w-48" />
    </>
  );
}

function Heading({ children = "My collection" }: { children?: ReactNode }) {
  return <h1 className={PAGE_TITLE}>{children}</h1>;
}

/** Someone's shared collection, read-only: the same filters and grid as the owner's, without editing or importing. */
export function SharedCollectionView({ code }: { code: string }) {
  const view = useSharedCollectionView(code);
  const heading = view.status === "ready" && view.displayName ? `${view.displayName}'s collection` : "Shared collection";

  return (
    <div className={SHEET_STACK}>
      {view.status === "loading" && (
        <PageLoading shape="grid" label="Loading the collection" view="collection">
          <LoadProgress loaded={view.loaded} total={view.total} />
        </PageLoading>
      )}
      {view.status === "error" && (
        <Sheet as="div" className="flex flex-col gap-4">
          <Heading>{heading}</Heading>
          <ErrorText>{view.message}</ErrorText>
        </Sheet>
      )}
      {view.status === "ready" && <SharedReady items={view.items} sets={view.sets} art={view.art} tokens={view.tokens} heading={heading} />}
    </div>
  );
}

/** A visitor may flip a card's printings in the zoom; nothing is saved, and the owner's choices stay as they are. */
function SharedReady({
  items: loaded,
  sets,
  art,
  tokens,
  heading,
}: {
  items: CollectionViewItem[];
  sets: CardSet[];
  art: CollectionArt | null;
  tokens: CollectionTokenEntry[];
  heading: string;
}) {
  const [items, setItems] = useState(loaded);
  return (
    <CollectionBrowser
      items={items}
      sets={sets}
      tokens={tokens}
      owner={false}
      header={<CollectionHeader items={items} art={art} heading={heading} />}
      onChoosePrinting={(item, choice) => setItems((list) => list.map((i) => (i === item ? withPrinting(i, choice) : i)))}
    />
  );
}

function ReadyView({
  items: loaded,
  sets,
  where,
  art: loadedArt,
  tokens,
  tokensProblem,
}: {
  items: CollectionViewItem[];
  sets: CardSet[];
  where: "browser" | "account";
  art: CollectionArt | null;
  tokens: CollectionTokenEntry[];
  tokensProblem: string | null;
}) {
  const editor = useCollectionEditor(loaded, where);
  const tokenEditor = useTokenEditor(tokens, where, editor.notify);
  const sharing = useCollectionSharing(where);
  const [editing, setEditing] = useState(false);
  const [art, setArt] = useState(loadedArt);
  const [artFrom, setArtFrom] = useState(loadedArt);
  // The saved art arrives after the cards: follow it until the player picks their own.
  if (loadedArt !== artFrom) {
    setArtFrom(loadedArt);
    setArt(loadedArt);
  }
  // While editing, cards taken out stay on screen at 0; Done editing lets them go.
  const items = editing ? editor.items : editor.visible;

  function finishEditing() {
    editor.flush();
    void tokenEditor.flush();
    setEditing(false);
  }

  async function changeArt(next: CollectionArt | null) {
    const before = art;
    setArt(next);
    const problem = await saveCollectionArt(where, next);
    if (problem) {
      setArt(before);
      editor.fail(problem);
    }
  }

  return (
    <>
      <CollectionBrowser
        items={items}
        sets={sets}
        tokens={editing ? tokenEditor.entries : tokenEditor.visible}
        tokensProblem={tokensProblem}
        owner
        header={
          <CollectionHeader
            items={editor.visible}
            art={art}
            heading="My collection"
            saved={where === "account" ? "Saved to your account." : "Saved in this browser."}
            corner={
              <CollectionSettings
                items={editor.visible}
                where={where}
                art={art}
                onArtChange={(next) => void changeArt(next)}
                sharing={sharing}
                onNotice={editor.notify}
              />
            }
            actions={<CollectionOwnerActions editing={editing} onToggleEditing={() => (editing ? finishEditing() : setEditing(true))} />}
          >
            {editing && (
              <div className="flex flex-col gap-3 border-t border-seam pt-4">
                <AddToCollection editor={editor} />
              </div>
            )}
          </CollectionHeader>
        }
        editing={editing}
        onDoneEditing={finishEditing}
        editableCards={editing ? (label, groupItems) => <EditableCards label={label} items={groupItems} editor={editor} /> : undefined}
        tokenEditor={editing ? tokenEditor : undefined}
        onChoosePrinting={(item, choice) => void editor.choosePrinting(item, choice)}
      />
      <CollectionToast notice={editor.notice} onDismiss={editor.dismissNotice} />
    </>
  );
}

/** The zoom's printings for a card, flipping to (and remembering) the one showing when it closes. */
function printingsFor(
  item: CollectionViewItem,
  onChoose: (item: CollectionViewItem, choice: PrintingChoice | null) => void,
): ZoomPrintings | undefined {
  const zoom = zoomPrintings(item);
  if (!zoom) return undefined;
  return {
    options: zoom.cards.map((card, i) => ({
      card,
      finish: zoom.printings[i]!.finish,
      label: printingLabel(zoom.printings[i]!, formatUsd),
    })),
    index: zoom.index,
    onPick: (index) => {
      const picked = zoom.printings[index];
      if (picked?.printingId) onChoose(item, { printingId: picked.printingId, finish: picked.finish });
    },
  };
}

/** A card's price in the grid and the list: one copy of the printing it shows, no date (owner, 2026-12-07). */
function Price({ item }: { item: CollectionViewItem }) {
  const usd = item.shown?.price;
  return usd === null || usd === undefined ? null : <span className="font-mono">{formatUsd(usd)}</span>;
}

/** Count each matching copy at its own finish's price. The displayed printing may be only one of several. */
function FilteredSubtotal({ groups }: { groups: { items: CollectionViewItem[] }[] }) {
  const { copies, unpriced, value } = useMemo(() => {
    let copies = 0;
    let unpriced = 0;
    let value = 0;
    for (const { items } of groups) {
      for (const item of items) {
        copies += item.quantity;
        for (const printing of item.printings) {
          if (printing.price === null) unpriced += printing.quantity;
          else value += printing.price * printing.quantity;
        }
      }
    }
    return { copies, unpriced, value };
  }, [groups]);

  return (
    <span>
      {count(copies)} {copies === 1 ? "copy" : "copies"}
      {copies > unpriced && (
        <>
          {" · "}
          <span className="font-mono text-foreground">{formatUsd(value)}</span>
          {unpriced > 0 && ` (${count(unpriced)} unpriced)`}
        </>
      )}
    </span>
  );
}

/**
 * A collection's filters and card groups. `owner` words it as the visitor's own; `editableCards`, while editing,
 * replaces each group's grid, and `tokenEditor` lets the tokens be taken out.
 */
function CollectionBrowser({
  items,
  sets,
  tokens,
  tokensProblem = null,
  owner,
  header,
  editing = false,
  onDoneEditing,
  editableCards,
  tokenEditor,
  onChoosePrinting,
}: {
  items: CollectionViewItem[];
  sets: CardSet[];
  tokens: CollectionTokenEntry[];
  tokensProblem?: string | null;
  owner: boolean;
  header: ReactNode;
  editing?: boolean;
  onDoneEditing?: () => void;
  editableCards?: ((label: string, items: CollectionViewItem[]) => ReactNode) | undefined;
  tokenEditor?: TokenEditor | undefined;
  onChoosePrinting: (item: CollectionViewItem, choice: PrintingChoice | null) => void;
}) {
  const whose = owner ? "your" : "this";
  const [filters, setFilters] = useState<CardFilterValue>(EMPTY_CARD_FILTERS);
  const deferredQuery = useDeferredValue(filters.query);
  // A search with codes is matched against the whole catalog and narrowed to what is owned here; words alone are read
  // off the cards, as before.
  const codeSearch = useCodeSearch(deferredQuery);
  const textQuery = codeSearch.isCode ? "" : deferredQuery;
  const codeIds = codeSearch.ids;
  const [setValue, setSetValue] = useState(ALL_SETS);
  const [finishValue, setFinishValue] = useState<Finish | "all">("all");
  // Quantity edits apply to the whole card. Always show the full count until Done editing.
  const finish = editing ? "all" : finishValue;
  const [collapsed, setCollapsed] = useState<ReadonlySet<PageGroup>>(new Set());
  const [view, setView] = useDeckView("collection");
  const [sort, setSort] = useCardSort("collection");
  // The filter bar answers at once; the list follows at a lower priority, rendered between frames.
  const listFilters = useDeferredValue(filters);
  const listSetValue = useDeferredValue(setValue);
  const listSort = useDeferredValue(sort);
  const listFinish = useDeferredValue(finish);
  // A change the list hasn't rendered yet: its groups' headings and Expand all wait for it, as for the motion it brings.
  const listPending =
    listFilters !== filters ||
    listSetValue !== setValue ||
    listSort !== sort ||
    listFinish !== finish ||
    deferredQuery !== filters.query ||
    codeSearch.pending;

  const majorSets = useMemo(() => majorSetsNewestFirst(sets), [sets]);
  const majorCodes = useMemo(() => new Set(majorSets.map((s) => s.code)), [majorSets]);
  const hasOtherSets = useMemo(() => items.some((i) => i.setCodes.some((code) => !majorCodes.has(code))), [items, majorCodes]);

  const groups = useMemo(() => {
    const setFilter = toSetFilter(listSetValue);
    const matching = { ...listFilters, query: textQuery };
    const byGroup = new Map<CollectionGroup, CollectionViewItem[]>();
    for (const original of items) {
      if (!matchesCardFilters(original.card, original.searchText, matching)) continue;
      if (codeIds && !codeIds.has(original.catalogCard.id)) continue;
      const item = editing
        ? matchesSet(original.setCodes, setFilter, majorCodes) && original
        : matchingCopies(original, listFinish, setFilter, majorCodes);
      if (!item) continue;
      const group = collectionGroup(item.card.typeLine);
      const inGroup = byGroup.get(group);
      if (inGroup) inGroup.push(item);
      else byGroup.set(group, [item]);
    }
    return COLLECTION_GROUPS.flatMap((group) => {
      const inGroup = byGroup.get(group);
      return inGroup ? [{ group, items: sortCards(inGroup, listSort, (item) => item.card) }] : [];
    });
  }, [items, listFilters, listSetValue, editing, listFinish, majorCodes, textQuery, codeIds, listSort]);

  // A token has no color, mana value or set in the filters, so any of those (or a finish) hides the group whole: one rule
  // for all of them. The search box reads a token's name and type.
  const shownTokens = useMemo(() => {
    // Codes search cards, and a token isn't one.
    if (codeSearch.isCode || hasCardFilters({ ...listFilters, query: "" }) || listSetValue !== ALL_SETS || listFinish !== "all") return [];
    return tokens.filter(({ token }) => matchesSearchText(cardSearchText(token), deferredQuery));
  }, [tokens, codeSearch.isCode, listFilters, listSetValue, listFinish, deferredQuery]);

  const shown = groups.reduce((n, g) => n + g.items.length, 0);
  // Stable per item, so only the plates whose own state changed re-render (`CardPlate` is memoised).
  const printingsOf = useKeyedCallback((item: CollectionViewItem) => printingsFor(item, choosePrinting));
  const [trailing] = useState(() => new WeakMap<CollectionViewItem, ReactNode>());
  const trailingOf = (item: CollectionViewItem) => {
    let node = trailing.get(item);
    if (!node) {
      node = <PlatePrinting item={item} />;
      trailing.set(item, node);
    }
    return node;
  };
  // As plates, the cards a filter hides erase before the groups take their new shape.
  const present = usePlatePresence(
    groups,
    (g) => g.group,
    (g) => g.items,
    (item) => item.catalogCard.id,
    (g) => view === "plates" && !editableCards && !collapsed.has(g.group),
  );
  const visibleGroups =
    view === "plates" && !editableCards
      ? present
      : groups.map((g) => ({ group: g, entries: g.items.map((entry) => ({ entry, leaving: false, gone: () => {} })) }));
  const filtering = hasCardFilters(filters) || setValue !== ALL_SETS || finish !== "all";
  // How many cards the open groups above each group show: the first screen's mount at once, the rest a few a frame.
  const cardsAbove = new Map<CollectionGroup, number>();
  visibleGroups.reduce((above, { group: g, entries }) => {
    cardsAbove.set(g.group, above);
    return collapsed.has(g.group) ? above : above + entries.length;
  }, 0);
  const pageGroups: PageGroup[] = [...groups.map((g) => g.group), ...(shownTokens.length > 0 ? (["tokens"] as const) : [])];
  const allCollapsed = pageGroups.length > 0 && pageGroups.every((group) => collapsed.has(group));
  const motionBusy = usePlateMotionBusy() || listPending;

  function clearFilters() {
    setFilters(EMPTY_CARD_FILTERS);
    setSetValue(ALL_SETS);
    setFinishValue("all");
  }

  function choosePrinting(item: CollectionViewItem, choice: PrintingChoice | null) {
    // A filtered view can omit other finishes. Save against the complete item, including those copies.
    const original = items.find((i) => i.catalogCard.id === item.catalogCard.id);
    if (original) onChoosePrinting(original, choice);
  }

  function toggleGroup(group: PageGroup) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  }

  return (
    <>
      {header}

      <CardFilters
        label={`Filter ${whose} collection`}
        searchLabel={`Search ${whose} collection by name, type or what it does`}
        placeholder="Search by name, type or what it does"
        codes
        value={filters}
        onChange={setFilters}
        // The count stays when nothing matches ("Showing 0 of …"); only the subtotal, with nothing to add up, goes.
        count={{ shown, total: items.length, details: shown > 0 && !editing && <FilteredSubtotal groups={groups} /> }}
        filtering={filtering}
        onClear={clearFilters}
        sort={sort}
        onSortChange={setSort}
        view={view}
        // Editing shows its own card tiles, so the choice waits until Done editing.
        onViewChange={editableCards ? undefined : setView}
        leading={
          // While editing, Done stays in reach in the pinned bar, wherever in the grid the edit was.
          editing &&
          onDoneEditing && (
            <Button type="button" size="lg" variant="outline" onClick={onDoneEditing}>
              Done editing
            </Button>
          )
        }
        countExtra={
          pageGroups.length > 1 && (
            <Button
              type="button"
              variant="link"
              size="sm"
              // Waits out a filter's erase and the list easing into shape, as each group's heading does.
              aria-disabled={motionBusy || undefined}
              className="h-auto p-0 aria-disabled:cursor-progress"
              onClick={() => !motionBusy && setCollapsed(new Set(allCollapsed ? [] : pageGroups))}
            >
              {allCollapsed ? "Expand all" : "Collapse all"}
            </Button>
          )
        }
        slot={
          <div className="flex min-w-0 items-center gap-2 sm:flex-1 lg:flex-none">
            <Select value={setValue} onValueChange={setSetValue}>
              <SelectTrigger aria-label="Set" className="min-w-0 flex-1 sm:data-[size=default]:h-11 lg:w-48 lg:flex-none xl:w-64">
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
            {!editing && (
              <Select
                value={finish}
                onValueChange={(value) => {
                  setFinishValue(value as Finish | "all");
                  // The player asked for foils: the ones already in view sweep again (new ones sweep as they appear).
                  if (value === "foil" || value === "etched") replayFoilSweeps();
                }}
              >
                <SelectTrigger aria-label="Finish" className="w-27 sm:data-[size=default]:h-11 md:w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All finishes</SelectItem>
                  <SelectItem value="foil">Foil</SelectItem>
                  <SelectItem value="etched">Etched</SelectItem>
                  <SelectItem value="nonfoil">Nonfoil</SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>
        }
      />

      {(codeSearch.ignored.length > 0 || codeSearch.error) && (
        <Sheet as="div" padding="bar" className="flex flex-col gap-2">
          <SearchNotes ignored={codeSearch.ignored} />
          {codeSearch.error && <Alert variant="destructive">{codeSearch.error}</Alert>}
        </Sheet>
      )}

      <PlateScope active={view === "plates" && !editableCards}>
        {visibleGroups.length === 0 && shownTokens.length === 0 ? (
          <Sheet as="div" className="flex flex-col items-start gap-2">
            <p>No cards in {whose} collection match those filters.</p>
            <Button type="button" variant="outline" onClick={clearFilters}>
              Clear filters
            </Button>
          </Sheet>
        ) : (
          visibleGroups.map(({ group: { group, items: groupItems }, entries }) => (
            <CollapsibleGroup
              pending={listPending}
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
                <ul aria-label={COLLECTION_GROUP_LABELS[group]} className={PLATE_COLUMNS}>
                  {entries.map(({ entry: item, leaving, gone }, index) => (
                    // A large collection's plates mount a few a frame after the first screen, never all in one task.
                    <PlateInFrames
                      key={item.catalogCard.id}
                      immediate={(cardsAbove.get(group) ?? 0) + index < FIRST_SCREEN_PLATES}
                      leaving={leaving}
                      onGone={gone}
                    >
                      <CardPlate
                        leaving={leaving}
                        onGone={gone}
                        card={item.card}
                        quantity={item.quantity}
                        finish={item.shown?.finish}
                        printings={printingsOf(item)}
                        trailing={trailingOf(item)}
                        href={`/card/${item.catalogCard.slug}`}
                      />
                    </PlateInFrames>
                  ))}
                </ul>
              ) : (
                <PocketGrid
                  zoomable
                  immediateCount={Math.max(0, FIRST_SCREEN_POCKETS - (cardsAbove.get(group) ?? 0))}
                  label={COLLECTION_GROUP_LABELS[group]}
                  items={groupItems.map((item) => ({
                    card: item.card,
                    href: `/card/${item.catalogCard.slug}`,
                    finish: item.shown?.finish,
                    printings: () => printingsFor(item, choosePrinting),
                    caption: (
                      <span className="flex flex-wrap gap-x-2 text-muted-foreground">
                        {item.quantity > 1 && <span className="font-mono">×{item.quantity}</span>}
                        <FinishLabel shown={item.shown?.finish} owned={item.printings} />
                        <Price item={item} />
                      </span>
                    ),
                  }))}
                />
              )}
            </CollapsibleGroup>
          ))
        )}
        {shownTokens.length > 0 && (
          <CollectionTokens
            tokens={shownTokens}
            open={!collapsed.has("tokens")}
            onToggle={() => toggleGroup("tokens")}
            pending={listPending}
            immediateCount={Math.max(0, FIRST_SCREEN_POCKETS - shown)}
            editor={tokenEditor}
          />
        )}
        {tokensProblem && (
          <Sheet as="div">
            <ErrorText>{tokensProblem}</ErrorText>
          </Sheet>
        )}
      </PlateScope>
    </>
  );
}

/** A list row's end: its finish, set from sm up and one copy's price. */
function PlatePrinting({ item }: { item: CollectionViewItem }) {
  const p = item.shown;
  return (
    <span className="flex items-center gap-2 px-2 text-sm whitespace-nowrap text-muted-foreground">
      {p?.setCode && <span className="font-mono max-sm:hidden">{p.setCode}</span>}
      <FinishLabel shown={p?.finish} owned={item.printings} />
      <Price item={item} />
    </span>
  );
}
