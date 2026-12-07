"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Download, Link2, Settings, Trash2, Upload, Image as ImageIcon } from "lucide-react";
import { collectionGroup, collectionValue, printingImages } from "@mtg/core/collection";
import type { CollectionArt } from "@mtg/core/contract";
import { collectionCsv, collectionText, type CollectionExportRow } from "@mtg/core/parse";
import { cn } from "cn";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { ArtHeader } from "@/components/ui/art-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ErrorText } from "@/components/ui/error-text";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import { setBrowserCollectionArt } from "@/lib/collection-display-prefs";
import { COLLECTION_EXPORT_FILE, collectionExportHref, type CollectionExportFormat } from "@/lib/collection-export";
import { withCollectionWrite } from "@/lib/collection-lock";
import { clearCollection, loadCollection } from "@/lib/collection-store";
import { HINT_TEXT, SEAL_BUTTON } from "@/lib/constants";
import { downloadText } from "@/lib/deck-download";
import { formatUsd } from "@/lib/format";
import { COLLECTION_VISTA } from "@/lib/landing-art";
import type { CollectionSharingState } from "./collection-sharing";
import { notifyCollectionChanged } from "./use-collection-source";
import { forgetAccountEntries, type CollectionViewItem } from "./use-collection-view";

const count = (n: number) => n.toLocaleString("en-US");

/** The settings menu's rows: a full touch target on phones. */
const MENU_ROW = "max-sm:min-h-11";

const isCommander = (item: CollectionViewItem) => item.quantity > 0 && collectionGroup(item.catalogCard.typeLine) === "legendary_creature";

/** The most valuable commander owned, by the price of the printing it shows: the header's art until the player picks. */
function defaultArtItem(items: readonly CollectionViewItem[]): CollectionViewItem | undefined {
  return items
    .filter(isCommander)
    .toSorted((a, b) => (b.shown?.price ?? -1) - (a.shown?.price ?? -1) || a.catalogCard.name.localeCompare(b.catalogCard.name))[0];
}

interface HeaderArt {
  src: string;
  credit: { cardName: string; cardSlug: string; artist: string };
}

/**
 * The art crop of a card as the collection holds it: the chosen (or shown) printing's when its artist is known, else
 * the card's own art and artist. Art without a credit is never shown, so a card with no artist at all has none.
 */
function artOf(item: CollectionViewItem, printingId: string | null): HeaderArt | null {
  const printing = item.printings.find((p) => p.printingId === printingId) ?? item.shown;
  const credit = { cardName: displayName(item.catalogCard), cardSlug: item.catalogCard.slug };
  if (printing?.printingId && printing.artist) {
    const crop = printingImages(item.catalogCard.images, printing.printingId)?.front.artCrop;
    if (crop) return { src: crop, credit: { ...credit, artist: printing.artist } };
  }
  const crop = item.catalogCard.images?.front.artCrop;
  return crop && item.catalogCard.artist ? { src: crop, credit: { ...credit, artist: item.catalogCard.artist } } : null;
}

/** The header's art: the chosen card's, else the most valuable commander's, else the collection pages' own vista. */
function headerArt(items: readonly CollectionViewItem[], art: CollectionArt | null): HeaderArt & { position: string } {
  const chosen = art ? items.find((i) => i.catalogCard.id === art.cardId && i.quantity > 0) : undefined;
  const item = chosen ?? defaultArtItem(items);
  const found = item && artOf(item, chosen ? art!.printingId : (item.shown?.printingId ?? null));
  if (found) return { ...found, position: "object-[center_30%]" };
  const { src, cardName, cardSlug, artist, position } = COLLECTION_VISTA;
  return { src, credit: { cardName, cardSlug, artist }, position };
}

/** The collection's first sheet: the art header, the heading, the counts and value, and (for the owner) the actions. */
export function CollectionHeader({
  items,
  art,
  heading,
  saved,
  actions,
  corner,
  children,
}: {
  items: readonly CollectionViewItem[];
  art: CollectionArt | null;
  heading: string;
  /** Where it is saved ("Saved to your account."), for the owner; left out for a visitor. */
  saved?: string;
  /** The owner's buttons under the heading. */
  actions?: ReactNode;
  /** Top right, beside the heading: the owner's settings wheel. */
  corner?: ReactNode;
  /** Under the heading row: the sharing switch, the editor. */
  children?: ReactNode;
}) {
  const owned = items.filter((i) => i.quantity > 0);
  const copies = owned.reduce((n, i) => n + i.quantity, 0);
  const value = collectionValue(owned.map((i) => i.printings));
  const shown = headerArt(items, art);
  return (
    <ArtHeader
      art={shown.src}
      credit={shown.credit}
      labelledBy="collection-heading"
      position={shown.position}
      className="flex flex-col gap-4 p-4 sm:p-6"
    >
      {/*
        One row: the heading block, the buttons, the settings wheel. On phones the wheel stays top right beside the
        heading and the buttons drop to their own line below (order-last).
      */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3">
            <h1 id="collection-heading" className="font-heading text-2xl leading-none font-semibold tracking-tight">
              {heading}
            </h1>
            {/* Phones: the counts beside the heading, as unique / total, explained on a tap. */}
            <TotalsHint unique={owned.length} total={copies} className="text-muted-foreground sm:hidden" />
          </div>
          <p className="mt-2 text-muted-foreground tabular-nums max-sm:hidden">
            {count(owned.length)} different cards, {count(copies)} copies
            {value > 0 && (
              <>
                , worth <span className="font-mono text-foreground">{formatUsd(value)}</span>
              </>
            )}
            .{saved && ` ${saved}`}
          </p>
          {value > 0 && (
            <p className="mt-1 text-muted-foreground sm:hidden">
              Worth <span className="font-mono text-foreground">{formatUsd(value)}</span>
            </p>
          )}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2 max-sm:order-last max-sm:basis-full sm:self-end">{actions}</div>}
        {corner && <div className="shrink-0 max-sm:-mt-2 max-sm:-mr-2 sm:self-end">{corner}</div>}
      </div>
      {children}
    </ArtHeader>
  );
}

/**
 * The counts beside the heading on phones, "1,099 / 2,596": a hint that opens "1,099 unique cards of a total 2,596"
 * on a tap or a click (and under a resting mouse), never on hover alone.
 */
function TotalsHint({ unique, total, className }: { unique: number; total: number; className?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const explanation = `${count(unique)} unique cards of a total ${count(total)}`;
  // A tap anywhere else, or Escape, closes it.
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <span
      ref={box}
      className={cn("relative", className)}
      onPointerEnter={(e) => e.pointerType === "mouse" && setOpen(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && setOpen(false)}
    >
      <button
        type="button"
        aria-label={explanation}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        // Opens, never toggles: a mouse resting on it has already opened it, and a click must not close it again.
        onClick={() => setOpen(true)}
        className={cn("inline-flex min-h-11 items-center tabular-nums", HINT_TEXT)}
      >
        {count(unique)} / {count(total)}
      </button>
      {open && (
        <span
          role="tooltip"
          id={id}
          className="absolute top-full right-0 z-30 w-max max-w-60 rounded-md border border-seam bg-sleeve px-2 py-1 text-sm text-foreground shadow-lift"
        >
          {explanation}
        </span>
      )}
    </span>
  );
}

/**
 * The owner's buttons: the seal to the deck tool and Edit collection. While editing, Done editing is the page's one
 * main action (the seal) and the deck tool waits until it is pressed.
 */
export function CollectionOwnerActions({ editing, onToggleEditing }: { editing: boolean; onToggleEditing: () => void }) {
  if (editing) {
    return (
      <button type="button" aria-pressed onClick={onToggleEditing} className={SEAL_BUTTON}>
        Done editing
      </button>
    );
  }
  return (
    <>
      <Link href="/deck" className={SEAL_BUTTON}>
        Use in the deck tool
      </Link>
      <Button type="button" size="lg" variant="outline" aria-pressed={false} onClick={onToggleEditing}>
        Edit collection
      </Button>
    </>
  );
}

/** The owner's settings wheel: header art, the public link, import, export, and clearing the collection. */
export function CollectionSettings({
  items,
  where,
  art,
  onArtChange,
  sharing,
  onNotice,
}: {
  items: readonly CollectionViewItem[];
  where: "browser" | "account";
  art: CollectionArt | null;
  onArtChange: (art: CollectionArt | null) => void;
  sharing: CollectionSharingState;
  /** Says how a menu action went, in the page's toast: a message, and whether it failed. */
  onNotice: (message: string, failed: boolean) => void;
}) {
  const [dialog, setDialog] = useState<"art" | "clear" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function exportAs(format: CollectionExportFormat) {
    setProblem(null);
    if (where === "account") {
      // Fetched rather than followed, so a refusal (signed out, rate limited) says so here instead of replacing the page.
      const response = await fetch(collectionExportHref(format)).catch(() => null);
      if (!response?.ok)
        return setProblem((await response?.text().catch(() => "")) || "Couldn't export your collection. Try again in a moment.");
      downloadText(await response.text(), `${COLLECTION_EXPORT_FILE}.${format}`, response.headers.get("Content-Type") ?? undefined);
      return;
    }
    // A browser collection never reaches the server: its export is built here from the stored rows.
    const stored = await loadCollection();
    if (!stored) return setProblem("This browser's collection has expired. Import it again.");
    const byCard = new Map(items.map((i) => [i.catalogCard.id as number, i]));
    const rows = stored.rows.flatMap((row): CollectionExportRow[] => {
      const item = byCard.get(row.cardId);
      if (!item) return [];
      const printing = item.printings.find((p) => p.printingId === row.printingId);
      return [
        {
          name: item.catalogCard.name,
          setCode: row.setCode ?? printing?.setCode ?? null,
          collectorNumber: printing?.collectorNumber ?? null,
          finish: row.finish,
          quantity: row.quantity,
          scryfallId: row.printingId,
          condition: row.condition,
          lang: row.lang,
        },
      ];
    });
    downloadText(
      format === "csv" ? collectionCsv(rows) : collectionText(rows),
      `${COLLECTION_EXPORT_FILE}.${format}`,
      format === "csv" ? "text/csv;charset=utf-8" : undefined,
    );
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="icon-lg" variant="ghost" aria-label="Collection settings">
            <Settings aria-hidden className="size-5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuItem className={MENU_ROW} onSelect={() => setDialog("art")}>
            <ImageIcon aria-hidden /> Change header art…
          </DropdownMenuItem>
          {sharing.available ? (
            <>
              <DropdownMenuCheckboxItem
                // A switch, not a tick: the menu item keeps its checkbox role for keyboards and screen readers.
                className={cn(MENU_ROW, "pr-1.5 [&>[data-slot=dropdown-menu-checkbox-item-indicator]]:hidden")}
                checked={sharing.shared}
                disabled={!sharing.loaded || sharing.saving}
                // The menu stays open, so the player sees the check move and Copy share link appear.
                onSelect={(e) => e.preventDefault()}
                onCheckedChange={(next) =>
                  void sharing.setShared(next).then((problem) => {
                    if (problem) onNotice(problem, true);
                  })
                }
              >
                <span className="flex grow flex-col">
                  Public link
                  <span className="text-xs text-muted-foreground">
                    {sharing.shared ? "Anyone with the link can see your cards." : "Only you can see your collection."}
                  </span>
                </span>
                {/* The site's switch, drawn: the item itself is what flips it. */}
                <span
                  aria-hidden
                  className={cn(
                    "relative inline-flex h-[18.4px] w-8 shrink-0 items-center rounded-full transition-colors duration-180",
                    sharing.shared ? "bg-primary" : "bg-input",
                  )}
                >
                  <span
                    className={cn(
                      "block size-4 rounded-full bg-background transition-transform",
                      sharing.shared ? "translate-x-[calc(100%-2px)]" : "translate-x-0",
                    )}
                  />
                </span>
              </DropdownMenuCheckboxItem>
              {sharing.shared && (
                <DropdownMenuItem
                  className={MENU_ROW}
                  onSelect={() =>
                    void sharing.copyLink().then((copied) => onNotice(copied ? "Link copied" : "Couldn't copy the link", !copied))
                  }
                >
                  <Link2 aria-hidden /> Copy share link
                </DropdownMenuItem>
              )}
            </>
          ) : (
            <DropdownMenuItem asChild className={MENU_ROW}>
              <Link href="/sign-in?next=/collection">
                <Link2 aria-hidden /> Sign in to share
              </Link>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild className={MENU_ROW}>
            <Link href="/collection/import">
              <Upload aria-hidden /> Import cards
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem className={MENU_ROW} onSelect={() => void exportAs("csv")}>
            <Download aria-hidden /> Export as CSV
          </DropdownMenuItem>
          <DropdownMenuItem className={MENU_ROW} onSelect={() => void exportAs("txt")}>
            <Download aria-hidden /> Export as text list
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" className={MENU_ROW} onSelect={() => setDialog("clear")}>
            <Trash2 aria-hidden /> Clear collection…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {problem && <ErrorText>{problem}</ErrorText>}
      <ArtPicker
        open={dialog === "art"}
        onClose={() => setDialog(null)}
        items={items}
        art={art}
        onPick={(next) => {
          setDialog(null);
          onArtChange(next);
        }}
      />
      <ClearDialog
        open={dialog === "clear"}
        onClose={() => setDialog(null)}
        where={where}
        cards={items.filter((i) => i.quantity > 0).length}
      />
    </>
  );
}

/** Saves the header art where the collection lives. Returns an error message, or null. */
export async function saveCollectionArt(where: "browser" | "account", art: CollectionArt | null): Promise<string | null> {
  if (where === "browser") {
    setBrowserCollectionArt(art);
    return null;
  }
  const r = await getApis().actions.setCollectionArt({ art });
  return r.ok ? null : r.error.message;
}

/** Picks the header art from the commanders the player owns, as the printings they show. */
function ArtPicker({
  open,
  onClose,
  items,
  art,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  items: readonly CollectionViewItem[];
  art: CollectionArt | null;
  onPick: (art: CollectionArt | null) => void;
}) {
  const commanders = useMemo(
    () => items.filter(isCommander).toSorted((a, b) => displayName(a.catalogCard).localeCompare(displayName(b.catalogCard))),
    [items],
  );
  const fallback = defaultArtItem(items);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {/* No card takes the focus on opening: its ring would read as the one picked. */}
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl" onOpenAutoFocus={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Header art</DialogTitle>
          <DialogDescription>
            Pick a commander from your collection; its art heads the page.
            {fallback && ` Until you pick, it's your most valuable commander, ${displayName(fallback.catalogCard)}.`}
          </DialogDescription>
        </DialogHeader>
        {commanders.length === 0 ? (
          <p className="text-muted-foreground">Your collection has no commanders yet.</p>
        ) : (
          <PocketGrid
            label="Commanders you own"
            items={commanders.map((item) => ({
              card: item.card,
              selected: (art?.cardId ?? fallback?.catalogCard.id) === item.catalogCard.id,
            }))}
            onSelect={(card) =>
              onPick({ cardId: card.id, printingId: commanders.find((i) => i.catalogCard.id === card.id)?.shown?.printingId ?? null })
            }
          />
        )}
        <DialogFooter>
          {art && (
            <Button type="button" variant="outline" size="lg" onClick={() => onPick(null)}>
              Use the default
            </Button>
          )}
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="lg">
              Cancel
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Clearing the whole collection, behind a confirmation: it can't be undone. */
function ClearDialog({ open, onClose, where, cards }: { open: boolean; onClose: () => void; where: "browser" | "account"; cards: number }) {
  const [clearing, setClearing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function clear() {
    setClearing(true);
    setProblem(null);
    if (where === "account") {
      const result = await withCollectionWrite(() => getApis().actions.deleteCollection());
      if (!result.ok) {
        setClearing(false);
        return setProblem(result.error.message);
      }
      forgetAccountEntries();
    } else {
      try {
        await clearCollection();
      } catch {
        setClearing(false);
        return setProblem("This browser wouldn't clear the collection. Try again.");
      }
    }
    setClearing(false);
    onClose();
    notifyCollectionChanged();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !clearing && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Clear your collection?</DialogTitle>
          <DialogDescription>
            All {count(cards)} cards leave your collection{where === "account" ? " and your account" : ""}. This can&apos;t be undone;
            export it first to keep a copy.
          </DialogDescription>
        </DialogHeader>
        {problem && <ErrorText>{problem}</ErrorText>}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" size="lg" disabled={clearing}>
              Keep it
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" size="lg" disabled={clearing} onClick={() => void clear()}>
            <Trash2 aria-hidden /> {clearing ? "Clearing…" : "Clear collection"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
