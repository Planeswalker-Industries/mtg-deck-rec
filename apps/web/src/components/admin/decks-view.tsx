"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import { Link as RouterLink } from "react-router-dom";
import { EyeOff, ExternalLink, Layers, Pencil, Search } from "lucide-react";
import { MAX_DECK_NAME_CHARS } from "@mtg/core/schemas";
import { cn } from "cn";
import type { AdminDeck, AdminDeckPage } from "@/lib/admin/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TEXT_LINK } from "@/lib/constants";
import type { AdminDataProvider } from "./data-provider";
import { Pill } from "./pill";

/** Typing waits this long for a pause before the list asks again: one request a word, not one a letter. */
const SEARCH_DEBOUNCE_MS = 350;
/** Placeholder rows while the first page loads. */
const SKELETON_ROWS = 4;

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

/** What a change did to a deck on the screen: hidden ones stay listed, marked private, until the list is reloaded. */
type DeckState = AdminDeck & { hidden?: boolean };

/**
 * Public deck moderation: every public deck, newest edit first, searchable by name, code or owner, with Rename and
 * Make private. Private decks are not listed (nobody but their owner sees them); an admin who needs one opens the
 * owner's Decks tab, which records the look. Both changes are recorded in the audit log.
 */
export function DecksView() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const queryKey = ["admin", "public-decks", search] as const;
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => dataProvider.getPublicDecks(search, pageParam),
    initialPageParam: null as AdminDeckPage["nextBefore"],
    getNextPageParam: (last: AdminDeckPage) => last.nextBefore,
  });
  const decks: DeckState[] | null = query.data?.pages.flatMap((page) => page.decks) ?? null;

  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  /** Changes one deck in the loaded pages, so a change shows without reloading (and re-ordering) the list. */
  function patch(id: string, change: Partial<DeckState>) {
    queryClient.setQueryData<InfiniteData<AdminDeckPage, AdminDeckPage["nextBefore"]>>(queryKey, (data) =>
      data
        ? { ...data, pages: data.pages.map((page) => ({ ...page, decks: page.decks.map((d) => (d.id === id ? { ...d, ...change } : d)) })) }
        : data,
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Public decks" />
      <p className="max-w-prose text-sm text-muted-foreground">
        Every public deck, newest edit first. Rename one whose name shouldn&apos;t be on the site, or make it private. Making a deck private
        hides its page from everyone but its owner; it still counts toward play rates, like every private deck, and its owner can make it
        public again. Both are recorded in the audit log.
      </p>

      <div className="relative min-w-0 sm:max-w-sm">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          aria-label="Search public decks"
          placeholder="Deck name, code or owner's email"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="bg-sleeve pl-9 text-base sm:text-sm"
        />
      </div>

      {query.isError && <ErrorText>{query.error.message}</ErrorText>}

      <div className="flex min-w-0 flex-col gap-4 border-t border-seam pt-4">
        {decks === null && !query.isError && (
          <div className="flex flex-col gap-2" role="status" aria-label="Loading the decks">
            {Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        )}
        {decks !== null && decks.length === 0 && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Layers aria-hidden className="size-4" />
            {search === "" ? "No public decks yet." : "No public deck matches that."}
          </p>
        )}
        {decks !== null && decks.length > 0 && (
          <ul aria-label="Public decks" className={cn("flex flex-col divide-y divide-seam", query.isFetching && "opacity-60")}>
            {decks.map((deck) => (
              <DeckRow key={deck.id} deck={deck} onChange={(change) => patch(deck.id, change)} />
            ))}
          </ul>
        )}
        {query.hasNextPage && (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            More decks
          </Button>
        )}
      </div>
    </div>
  );
}

function DeckRow({ deck, onChange }: { deck: DeckState; onChange: (change: Partial<DeckState>) => void }) {
  const [dialog, setDialog] = useState<"rename" | "hide" | null>(null);
  const commanders = deck.commanderNames.length > 0 ? deck.commanderNames.join(" and ") : "No commander";
  const owner = deck.ownerEmail ?? deck.ownerName ?? deck.userId;

  return (
    <li className="flex min-w-0 flex-col gap-2 py-3 first:pt-0 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 truncate text-sm font-semibold">{deck.name}</span>
          {deck.hidden && (
            <Pill tone="muted">
              <EyeOff aria-hidden size={12} />
              Now private
            </Pill>
          )}
        </span>
        <span className="truncate text-xs text-muted-foreground">{commanders}</span>
        <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="min-w-0">
            by{" "}
            <RouterLink to={`/users/${deck.userId}/show`} className={cn(TEXT_LINK, "break-all")}>
              {owner}
            </RouterLink>
          </span>
          <span className="font-mono">{deck.cardCount} cards</span>
          <span>updated {shortDate(deck.updatedAt)}</span>
          {!deck.hidden && (
            <a href={deck.path} target="_blank" rel="noreferrer" className={cn(TEXT_LINK, "inline-flex items-center gap-1")}>
              Open page
              <ExternalLink aria-hidden className="size-3" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
        </span>
      </div>
      {!deck.hidden && (
        <div className="flex shrink-0 gap-2">
          <Button type="button" variant="outline" className="h-11 gap-1.5 px-3 sm:h-9" onClick={() => setDialog("rename")}>
            <Pencil aria-hidden className="size-4" />
            Rename
          </Button>
          <Button type="button" variant="outline" className="h-11 gap-1.5 px-3 sm:h-9" onClick={() => setDialog("hide")}>
            <EyeOff aria-hidden className="size-4" />
            Make private
          </Button>
        </div>
      )}
      <RenameDialog deck={deck} open={dialog === "rename"} onClose={() => setDialog(null)} onRenamed={(name) => onChange({ name })} />
      <HideDialog deck={deck} open={dialog === "hide"} onClose={() => setDialog(null)} onHidden={() => onChange({ hidden: true })} />
    </li>
  );
}

function RenameDialog({
  deck,
  open,
  onClose,
  onRenamed,
}: {
  deck: DeckState;
  open: boolean;
  onClose: () => void;
  onRenamed: (name: string) => void;
}) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const [name, setName] = useState(deck.name);
  const rename = useMutation({
    mutationFn: (next: string) => dataProvider.renameDeck(deck.id, next),
    onSuccess: (result) => {
      onRenamed(result.name);
      onClose();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    rename.mutate(name);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        rename.reset();
        setName(deck.name);
        onClose();
      }}
    >
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Rename this deck?</DialogTitle>
            <DialogDescription>
              The new name shows on the deck&apos;s page and in its owner&apos;s list. The audit log keeps the old one.
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label="Deck name"
            value={name}
            maxLength={MAX_DECK_NAME_CHARS}
            onChange={(e) => setName(e.target.value)}
            className="bg-sleeve text-base sm:text-sm"
          />
          {rename.isError && <ErrorText>{rename.error.message}</ErrorText>}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={rename.isPending || name.trim() === "" || name.trim() === deck.name}>
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function HideDialog({ deck, open, onClose, onHidden }: { deck: DeckState; open: boolean; onClose: () => void; onHidden: () => void }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const hide = useMutation({
    mutationFn: () => dataProvider.hideDeck(deck.id),
    onSuccess: () => {
      onHidden();
      onClose();
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        hide.reset();
        onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Make “{deck.name}” private?</DialogTitle>
          <DialogDescription>
            Its page answers “not found” to everyone but its owner, and it leaves the homepage. It still counts toward play rates, and its
            owner can make it public again.
          </DialogDescription>
        </DialogHeader>
        {hide.isError && <ErrorText>{hide.error.message}</ErrorText>}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" disabled={hide.isPending} onClick={() => hide.mutate()}>
            Make private
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
