"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import type {
  Bracket,
  CardId,
  CardSummary,
  DeckAnalysis,
  DeckBudget,
  DeckId,
  DeckInput,
  DeckPrinting,
  StatChoices,
} from "@mtg/core/contract";
import { collectionShortfall, type CollectionShortfall } from "@mtg/core/collection";
import { MAX_DECK_NAME_CHARS } from "@mtg/core/schemas";
import type { DeckPlacement } from "@mtg/core/journey";
import type { CollectionSource } from "@/components/collection/use-collection-source";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import { addShortfallToCollection, collectionCounts } from "@/lib/deck-collection";
import { signInToSaveHref, stashPendingSave } from "@/lib/pending-save";
import { ErrorText } from "@/components/ui/error-text";
import { BuyButtons } from "@/components/decks/buy-buttons";
import { cartLinks } from "@/lib/affiliate";
import { PageTour } from "@/components/tour/page-tour";
import { reportClientError } from "@/lib/client-error-report";

/** A save waiting on the player's answer about the cards their collection lacks. */
interface Confirm {
  name: string;
  deck: DeckInput;
  shortfall: CollectionShortfall[];
  names: Map<CardId, string>;
  /** TCGplayer carts for the missing copies, by the cards' full names. */
  carts: string[];
}

/** Whether the visitor is signed in, as far as the collection source knows; while it loads, the save finds out. */
const isSignedIn = (source: CollectionSource) => source.kind === "account" || source.kind === "loading" || source.signedIn;

/**
 * Saves the analysed deck to the signed-in user's account. Saving is deliberately explicit: a new deck is public,
 * so a throwaway paste must never become a page on its own.
 *
 * When the player has a collection, cards the deck uses more copies of than they own are listed before saving, with
 * a separate choice to add them to the collection. A signed-out player is sent to sign in
 * with the deck (and any copies they chose to add) kept for them, and the tool finishes the save when they come back.
 *
 * Once it has been saved the tool goes on editing that deck, so this hands the deck over through `onSaved` and has
 * nothing more to say.
 */
export function SaveDeckButton({
  analysis,
  bracket,
  onSaved,
  defaultOpen = false,
  original,
  beforeSave,
  collection,
  defaultName,
  statChoices,
  budget,
  competitive,
  printingsFor,
  placementFor,
  onCancel,
}: {
  /** The printings the decklist names for a deck (v51), read as the save goes out. */
  printingsFor?: ((deck: DeckInput) => DeckPrinting[]) | undefined;
  /** Who placed a deck's cards (T135), read as the save goes out. */
  placementFor?: ((deck: DeckInput) => DeckPlacement) | undefined;
  /** The player's budget (T091), saved with the deck for its owner. */
  budget?: DeckBudget | undefined;
  /** The Tournament (cEDH) switch (v49), saved with the deck. */
  competitive?: boolean | undefined;
  /** Runs when the name form is cancelled, after it closes. */
  onCancel?: (() => void) | undefined;
  /** The player's choices for Deck stats lines, saved with the deck. */
  statChoices?: StatChoices | undefined;
  analysis: DeckAnalysis;
  /**
   * The bracket the player chose, stored with the deck so reopening it comes back the same. Null while the bracket is
   * only estimated: an estimate isn't pinned, so reopening estimates it again from the cards the deck has by then.
   */
  bracket: Bracket | null;
  onSaved: (deck: { deckId: DeckId; code: string; name: string }) => void;
  /** Opens on the name form, for when the player has already asked to save (the journey's Review). */
  defaultOpen?: boolean;
  /** The deck the player brought, when the tool changed it: kept beside the saved deck as its original. */
  original?: DeckInput | undefined;
  /**
   * Runs before the write and may hand back a newer analysis to save instead, e.g. the deckbuilder's edit that was
   * still waiting to go into the decklist.
   */
  beforeSave?: (() => Promise<DeckAnalysis | null>) | undefined;
  /** The player's collection, which the deck is checked against. */
  collection: CollectionSource;
  /** A name the player already gave the deck, offered in place of its commanders' names. */
  defaultName?: string | null | undefined;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(defaultOpen);
  const [name, setName] = useState(() => defaultName ?? suggestedDeckName(analysis));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const signedIn = isSignedIn(collection);

  /** Keeps the deck for after sign-in and goes there. */
  function signInToSave(deckName: string, deck: DeckInput) {
    stashPendingSave({
      name: deckName,
      deck,
      bracket,
      original,
      statChoices,
      budget,
      competitive,
      printings: printingsFor?.(deck),
      placement: placementFor?.(deck),
    });
    router.push(signInToSaveHref() as Route);
  }

  /** Adds the chosen copies to the collection, then saves the deck (or hands it over to sign-in). */
  async function finish(deckName: string, deck: DeckInput, add: CollectionShortfall[], names: Map<CardId, string>) {
    setBusy(true);
    setError(null);
    try {
      await addShortfallToCollection(collection, signedIn, add, names);
    } catch (err) {
      reportClientError("decks.saveShortfall", err, { context: { cards: add.length, signedIn } });
      setBusy(false);
      setError(`Couldn't add the cards to your collection: ${err instanceof Error ? err.message : "try again."}`);
      return;
    }
    if (!signedIn) {
      signInToSave(deckName, deck);
      return;
    }
    const result = await getApis().actions.saveDeck({
      name: deckName,
      deck,
      isPublic: true,
      ...(bracket === null ? {} : { bracket }),
      ...(original ? { original } : {}),
      ...(statChoices ? { statChoices } : {}),
      ...(budget ? { budget } : {}),
      // A new deck starts off, so only an on switch needs sending.
      ...(competitive ? { competitive: true } : {}),
      ...(printingsFor ? { printings: printingsFor(deck) } : {}),
      ...placementFor?.(deck),
    });
    setBusy(false);
    if (result.ok) {
      setConfirm(null);
      onSaved({ ...result.data, name: deckName });
    } else if (result.error.code === "UNAUTHENTICATED") signInToSave(deckName, deck);
    else setError(result.error.message);
  }

  /** Checks an existing collection for missing cards, or saves straight away. */
  async function submit(deckName: string) {
    setBusy(true);
    setError(null);
    const fresh = beforeSave ? await beforeSave() : null;
    const deck = (fresh ?? analysis).deck;
    if (collection.kind === "none") {
      await finish(deckName, deck, [], new Map());
      return;
    }
    const shortfall = collectionShortfall(deck, await collectionCounts(collection));
    if (shortfall.length === 0) {
      await finish(deckName, deck, [], new Map());
      return;
    }
    const cards = await getApis().catalog.collectionCards({ cardIds: shortfall.map((s) => s.cardId), setCodes: [] });
    const found = cards.ok ? cards.data.cards.map(({ card }) => card) : [];
    const names = new Map(found.map((card) => [card.id, displayName(card)] as const));
    const fullNames = new Map(found.map((card) => [card.id, card.name] as const));
    const carts = cartLinks(
      shortfall.flatMap(({ cardId, missing }) => {
        const cardName = fullNames.get(cardId);
        return cardName === undefined ? [] : [{ name: cardName, quantity: missing }];
      }),
    );
    setBusy(false);
    setConfirm({ name: deckName, deck, shortfall, names, carts });
  }

  function cancel() {
    setOpen(false);
    onCancel?.();
  }

  if (!open) {
    return (
      <Button type="button" size="sm" onClick={() => setOpen(true)}>
        Save
      </Button>
    );
  }

  const listed = confirm
    ? [...confirm.shortfall].sort((a, b) => (confirm.names.get(a.cardId) ?? "").localeCompare(confirm.names.get(b.cardId) ?? ""))
    : [];
  const missingCards = confirm?.shortfall.reduce((total, { missing }) => total + missing, 0) ?? 0;

  return (
    <>
      <form
        className="flex flex-wrap items-center justify-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = name.trim();
          if (!trimmed || busy) return;
          void submit(trimmed);
        }}
      >
        {/* The name form's tour, the first time it opens. */}
        <PageTour id="save-deck" />
        <Input
          autoFocus
          data-tour="save-deck.name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && cancel()}
          aria-label="Deck name"
          maxLength={MAX_DECK_NAME_CHARS}
          className="h-9 w-56"
        />
        <Button type="submit" size="sm" data-tour="save-deck.save" disabled={busy || name.trim() === ""}>
          {busy ? "Saving…" : "Save"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={cancel}>
          Cancel
        </Button>
        {!signedIn && (
          <p className="w-full text-right text-xs text-muted-foreground">You&apos;ll sign in to save it; the deck comes with you.</p>
        )}
        {error && !confirm && <ErrorText className="w-full text-right">{error}</ErrorText>}
      </form>

      <Drawer open={confirm !== null} onOpenChange={(next) => !next && !busy && setConfirm(null)}>
        <DrawerContent side="bottom" className="px-4 py-6">
          <DrawerHeader className="p-0 pr-8">
            <DrawerTitle>
              {missingCards} {missingCards === 1 ? "card isn't" : "cards aren't"} in your collection
            </DrawerTitle>
            <DrawerDescription>The deck saves either way. Your collection only changes if you say you own these.</DrawerDescription>
          </DrawerHeader>
          <ul className="mt-3 columns-2 gap-4 text-sm">
            {listed.map(({ cardId, missing }) => (
              <li key={cardId} className="break-inside-avoid">
                <span className="font-mono tabular-nums">{missing}×</span> {confirm?.names.get(cardId) ?? "Unknown card"}
              </li>
            ))}
          </ul>
          {!signedIn && (
            <p className="mt-3 text-sm text-muted-foreground">Next you&apos;ll sign in, with Google or your email, to save your deck.</p>
          )}
          {error && <ErrorText className="mt-3">{error}</ErrorText>}
          <DrawerFooter className="mt-4 flex-row flex-wrap items-start justify-end gap-2 p-0">
            {/* Buy is the sheet's seal (owner, 2026-11-25): the missing copies go to a TCGplayer cart in a new tab, and
                the deck saves here as Save does, collection untouched. */}
            {confirm && (
              <BuyButtons
                carts={confirm.carts}
                onBuy={() => void finish(confirm.name, confirm.deck, [], confirm.names)}
                seal
                align="end"
                className="w-full"
              />
            )}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => confirm && void finish(confirm.name, confirm.deck, [], confirm.names)}
            >
              {busy ? "Saving…" : "Save"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => confirm && void finish(confirm.name, confirm.deck, confirm.shortfall, confirm.names)}
            >
              I own these — add them and save
            </Button>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    </>
  );
}

/**
 * What a deck is called until the player names it: its commanders. Prefilled in the save form, so saving is one click
 * for anyone who doesn't care about the name.
 */
export function suggestedDeckName(analysis: DeckAnalysis): string {
  return deckNameFor(analysis.commanderKey.commanders);
}

/** The same name from the commanders alone: a built deck's Buy saves it before any analysis (T102). */
export function deckNameFor(commanders: readonly CardSummary[]): string {
  const names = commanders.map(displayName);
  return names.length === 0 ? "My Commander deck" : names.join(" and ").slice(0, MAX_DECK_NAME_CHARS);
}
