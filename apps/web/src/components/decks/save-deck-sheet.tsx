"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { cn } from "cn";
import type { CardId, CardSummary, DeckAnalysis, DeckId, DeckInput, Result } from "@mtg/core/contract";
import { tcgplayerPriceOf } from "@mtg/core/shop";
import { collectionShortfall, type CollectionShortfall } from "@mtg/core/collection";
import { pendingSaveInput, type PendingSave } from "@mtg/core/parse";
import { isBasicLand } from "@mtg/core/journey";
import { MAX_DECK_NAME_CHARS } from "@mtg/core/schemas";
import type { BuyLine } from "@mtg/core/shop";
import type { CollectionSource } from "@/components/collection/use-collection-source";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import { addShortfallToCollection, collectionCounts } from "@/lib/deck-collection";
import { signInToSave } from "@/lib/pending-save";
import { leaveSheet } from "@/lib/close-on-back";
import { ACTION_STACK, SEAL_BUTTON, SEAL_OUTLINE_BUTTON } from "@/lib/constants";
import { ErrorText } from "@/components/ui/error-text";
import { BuyButtons } from "@/components/decks/buy-buttons";
import { VisibilityChoice } from "@/components/decks/deck-visibility";
import { reportClientError } from "@/lib/client-error-report";
import { useResetWhenHidden } from "@/lib/use-reset-when-hidden";

/** A deck as the sheet saves it: everything but its id and what the player says there, its name and who can see it. */
export type SheetDeck = Omit<PendingSave, "deckId" | "name" | "isPublic">;

export interface SavedFromSheet {
  deckId: DeckId;
  code: string;
  name: string;
}

/** A save waiting on the player's answer about the cards their collection lacks. */
interface Confirm {
  name: string;
  shortfall: CollectionShortfall[];
  names: Map<CardId, string>;
  /** The missing copies as Buy takes them, by the cards' full names. */
  lines: BuyLine[];
}

/** The sheet's save: under way, or why the last one failed. */
type Saving = { status: "idle" } | { status: "saving" } | { status: "failed"; message: string };

/** Whether the visitor is signed in, as far as the collection source knows; while it loads or couldn't ask, the save finds out. */
const isSignedIn = (source: CollectionSource) =>
  source.kind === "account" || source.kind === "loading" || source.signedIn || (source.kind === "none" && source.checkFailed === true);

/**
 * The Save sheet, over the page the player asked from (a round's Save, a built deck's Save deck): the deck's name,
 * who can see it, one Save. Closing it leaves that page as it was. Saving is deliberately explicit: a new deck is
 * public unless the player says otherwise, so a throwaway paste must never become a page on its own.
 *
 * When the player has a collection, cards the deck uses more copies of than they own are listed before saving (basic
 * lands aside: they are always at hand), with a separate choice to add them to the collection. A collection that can't be
 * read lists nothing: what is missing isn't known, so the deck just saves. A signed-out player is sent to sign in
 * with the deck (and any copies they chose to add) kept for them, and the tool finishes the save when they come back.
 */
export function SaveDeckSheet({
  read,
  defaultName,
  defaultPrivate = false,
  collection,
  saveInTurn,
  deckIdFor,
  onSaved,
  returnTo,
  onSignIn,
  onClose,
}: {
  /** The deck to save, read as Save is pressed; null if the page no longer holds one. */
  read: () => SheetDeck | null;
  /** A name the player already gave the deck, or its commanders'. */
  defaultName: string;
  /** The player chose Private for this deck before (a save given up at sign-in): the sheet opens on it. */
  defaultPrivate?: boolean;
  /** The player's collection, which the deck is checked against. */
  collection: CollectionSource;
  /** Runs the save once no other save from this page does; `deckIdFor` is asked then. */
  saveInTurn: <T>(save: () => Promise<T>) => Promise<T>;
  /** The id these cards are saved under: a new deck's, the same at every press, or that of the one an earlier Buy or Save made. */
  deckIdFor: (deck: DeckInput) => DeckId;
  onSaved: (saved: SavedFromSheet, deck: SheetDeck) => void;
  /** The page that finishes the save of a signed-out player, once they are signed in. */
  returnTo: () => string;
  /** Runs as a signed-out player is sent to sign in, with what they asked to save. */
  onSignIn?: ((save: PendingSave) => void) | undefined;
  onClose: () => void;
}) {
  const router = useRouter();
  const nameId = useId();
  const [name, setName] = useState(defaultName);
  /** Null until the player picks: Public shows, and a deck already saved keeps what it has. */
  const [visibility, setVisibility] = useState<boolean | null>(defaultPrivate ? false : null);
  const [saving, setSaving] = useState<Saving>({ status: "idle" });
  const busy = saving.status === "saving";
  const error = saving.status === "failed" ? saving.message : null;
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  /** What opened the sheet, which gets the focus back when it closes. */
  const [opener] = useState(() => document.activeElement);
  const signedIn = isSignedIn(collection);
  // Sent to sign in and back: the sheet is still here, and its Save must answer again.
  useResetWhenHidden(() => setSaving((now) => (now.status === "saving" ? { status: "idle" } : now)));

  /** Keeps the deck for after sign-in and goes there. */
  function signIn(save: PendingSave) {
    onSignIn?.(save);
    leaveSheet(router, signInToSave(save, returnTo()) as Route);
  }

  /** A new deck, or the one saved from this page before: Private hides that one too, even while a Buy is still making it. */
  async function write(save: PendingSave): Promise<Result<SavedFromSheet>> {
    const { actions } = getApis();
    const r = await actions.saveDeck(pendingSaveInput(save));
    if (!r.ok) return r;
    // A save never publishes a deck that is there already: a player who picked Public here gets it in a call of its own.
    if (visibility === true) {
      const set = await actions.setDeckVisibility({ deckId: r.data.deckId, isPublic: true });
      if (!set.ok) return set;
    }
    return { ok: true, data: { deckId: r.data.deckId, code: r.data.code, name: save.name } };
  }

  /** Adds the chosen copies to the collection, then saves the deck (or hands it over to sign-in). */
  async function finish(deckName: string, add: CollectionShortfall[], names: Map<CardId, string>) {
    const deck = read();
    if (!deck) return;
    setSaving({ status: "saving" });
    try {
      await addShortfallToCollection(collection, signedIn, add, names);
    } catch (err) {
      reportClientError("decks.saveShortfall", err, { context: { cards: add.length, signedIn } });
      setSaving({
        status: "failed",
        message: `Couldn't add the cards to your collection: ${err instanceof Error ? err.message : "try again."}`,
      });
      return;
    }
    const { save, result } = await saveInTurn(async () => {
      const asked: PendingSave = { ...deck, deckId: deckIdFor(deck.deck), name: deckName, isPublic: visibility ?? true };
      return { save: asked, result: signedIn ? await write(asked) : null };
    });
    if (result === null) {
      signIn(save);
      return;
    }
    if (!result.ok && result.error.code !== "UNAUTHENTICATED") {
      setSaving({ status: "failed", message: result.error.message });
      return;
    }
    setSaving({ status: "idle" });
    if (result.ok) onSaved(result.data, deck);
    else signIn(save);
  }

  /** Checks an existing collection for missing cards, or saves straight away. */
  async function submit(deckName: string) {
    const deck: DeckInput | undefined = read()?.deck;
    if (!deck) return;
    setSaving({ status: "saving" });
    const owned = collection.kind === "none" ? null : await collectionCounts(collection);
    const shortfall = owned?.ok ? collectionShortfall(deck, owned.data) : [];
    if (shortfall.length === 0) {
      await finish(deckName, [], new Map());
      return;
    }
    const cards = await getApis().catalog.collectionCards({ cardIds: shortfall.map((s) => s.cardId), setCodes: [] });
    const found = cards.ok ? cards.data.cards.map(({ card }) => card) : [];
    const names = new Map(found.map((card) => [card.id, displayName(card)] as const));
    const byId = new Map(found.map((card) => [card.id, card] as const));
    // Basic lands are always at hand, as every list of cards to buy takes them.
    const lacking = shortfall.filter(({ cardId }) => {
      const card = byId.get(cardId);
      return card === undefined || !isBasicLand(card);
    });
    if (lacking.length === 0) {
      await finish(deckName, [], new Map());
      return;
    }
    const lines = lacking.flatMap(({ cardId, missing }): BuyLine[] => {
      const card = byId.get(cardId);
      return card === undefined ? [] : [{ cardId, name: card.name, quantity: missing, usd: tcgplayerPriceOf(card.price)?.usd ?? null }];
    });
    setSaving({ status: "idle" });
    setConfirm({ name: deckName, shortfall: lacking, names, lines });
  }

  const listed = confirm
    ? [...confirm.shortfall].sort((a, b) => (confirm.names.get(a.cardId) ?? "").localeCompare(confirm.names.get(b.cardId) ?? ""))
    : [];
  const missingCards = confirm?.shortfall.reduce((total, { missing }) => total + missing, 0) ?? 0;

  return (
    <Drawer closeOnBack open onOpenChange={(next) => !next && !busy && onClose()}>
      <DrawerContent
        side="bottom"
        paper
        // The missing cards can run long: the drawer holds still, its list scrolls, and the ways on stay in view.
        className={confirm === null ? "gap-4 px-4 pt-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))]" : "overflow-hidden"}
        aria-describedby={undefined}
        // The name is filled in already: focusing it would raise a phone's keyboard over the choice and Save.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
        }}
      >
        {confirm === null ? (
          <>
            <DrawerHeader className="p-0 pr-8">
              <DrawerTitle>Save deck</DrawerTitle>
            </DrawerHeader>
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = name.trim();
                if (!trimmed || busy) return;
                void submit(trimmed);
              }}
            >
              <div className="flex flex-col gap-2">
                <Label htmlFor={nameId} className="font-semibold">
                  Name
                </Label>
                <Input
                  id={nameId}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={MAX_DECK_NAME_CHARS}
                  autoComplete="off"
                />
              </div>
              <VisibilityChoice isPublic={visibility ?? true} onChange={setVisibility} />
              {error && <ErrorText>{error}</ErrorText>}
              <div className="flex flex-col gap-2">
                <button
                  type="submit"
                  className={cn(SEAL_BUTTON, "w-full disabled:pointer-events-none disabled:opacity-50")}
                  disabled={busy || name.trim() === ""}
                >
                  {busy ? "Saving…" : "Save"}
                </button>
                {!signedIn && <p className="text-sm text-muted-foreground">You will be asked to sign in to save.</p>}
              </div>
            </form>
          </>
        ) : (
          <>
            <DrawerHeader className="shrink-0 px-4 pt-6 pr-12 pb-3">
              <DrawerTitle>
                {missingCards} {missingCards === 1 ? "card isn't" : "cards aren't"} in your collection
              </DrawerTitle>
              <DrawerDescription>The deck saves either way. Your collection only changes if you say you own these.</DrawerDescription>
            </DrawerHeader>
            <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-3">
              <ul className="columns-2 gap-4 text-sm">
                {listed.map(({ cardId, missing }) => (
                  <li key={cardId} className="break-inside-avoid">
                    <span className="font-mono tabular-nums">{missing}×</span> {confirm.names.get(cardId) ?? "Unknown card"}
                  </li>
                ))}
              </ul>
            </div>
            <DrawerFooter className="mt-0 shrink-0 gap-3 border-t border-seam px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
              {!signedIn && <p className="text-sm text-muted-foreground">You will be asked to sign in to save.</p>}
              {error && <ErrorText>{error}</ErrorText>}
              {/* Buy is the sheet's seal (owner, 2026-11-25): the missing copies go to a TCGplayer cart in a new tab, and
                  the deck saves here as Save does, collection untouched. */}
              <BuyButtons
                placement="saveDialog"
                lines={confirm.lines}
                // Its links can't be disabled, and a cart in two parts is two presses: the second is this same save.
                onBuy={() => {
                  if (!busy) void finish(confirm.name, [], confirm.names);
                }}
                seal
                className="max-sm:items-stretch max-sm:[&_a]:flex-1 max-sm:[&>div>*]:flex-1"
              />
              {/* Beside a seal: its quiet partners, in the same shape. */}
              <div className={ACTION_STACK}>
                <button
                  type="button"
                  className={cn(SEAL_OUTLINE_BUTTON, "disabled:pointer-events-none disabled:opacity-50")}
                  disabled={busy}
                  onClick={() => void finish(confirm.name, [], confirm.names)}
                >
                  {busy ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  className={cn(SEAL_OUTLINE_BUTTON, "disabled:pointer-events-none disabled:opacity-50")}
                  disabled={busy}
                  onClick={() => void finish(confirm.name, confirm.shortfall, confirm.names)}
                >
                  I own these — add them and save
                </button>
              </div>
            </DrawerFooter>
          </>
        )}
      </DrawerContent>
    </Drawer>
  );
}

/**
 * What a deck is called until the player names it: its commanders. Prefilled in the save sheet, so saving is one tap
 * for anyone who doesn't care about the name.
 */
export function suggestedDeckName(analysis: DeckAnalysis): string {
  return deckNameFor(analysis.commanderKey.commanders);
}

/** The same name from the commanders alone: a built deck is saved before any analysis (T102). */
export function deckNameFor(commanders: readonly CardSummary[]): string {
  const names = commanders.map(displayName);
  return names.length === 0 ? "My Commander deck" : names.join(" and ").slice(0, MAX_DECK_NAME_CHARS);
}
