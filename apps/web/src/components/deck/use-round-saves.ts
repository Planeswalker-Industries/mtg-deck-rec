"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { deckKey, placementIn } from "@mtg/core/journey";
import { MAX_DECK_NAME_CHARS } from "@mtg/core/schemas";
import type { BuySaveState } from "@/components/decks/buy-buttons";
import { suggestedDeckName, type SheetDeck } from "@/components/decks/save-deck-sheet";
import { getApis } from "@/lib/api/client";
import { useOnScreen } from "@/lib/use-on-screen";
import { commandersOf, useDeckSession } from "./deck-session";
import type { RoundSave } from "./journey/round-bar";
import type { SheetStart } from "./new-deck-sheet";
import { editorUrl, savedDeckUrl } from "./use-deck-saves";

/** Saving from the round's page: Save, Save changes, Save as copy and Buy's. */
export function useRoundSaves() {
  const router = useRouter();
  const { tool, journey, saves, signedIn } = useDeckSession();
  const { analysis } = tool;
  const isOnScreen = useOnScreen();
  const { menu: saveMenu, sendMenu: sendSaveMenu } = saves;
  /** The commander's, for a saved deck's address. */
  const slug = analysis?.commanderKey.commanders[0]?.slug;
  /** The Save sheet, for a deck that isn't saved yet. */
  const [sheet, setSheet] = useState<SheetStart | null>(null);

  /**
   * Save changes: the round's result is written into the open account deck, before the tool takes it as its deck, so a
   * failed write leaves the round, its choices and Undo as they were. Once stored, the player goes to the deck's page,
   * and the tool starts a new round on the result; one who went elsewhere meanwhile stays there.
   */
  async function saveChanges() {
    const text = journey.resultText();
    const deck = journey.deck;
    const open = tool.openDeck;
    if (text === null || !deck || !open || saveMenu.status === "saving") return;
    const placement = saves.roundPlacement();
    sendSaveMenu({ type: "pressed", action: "changes" });
    const about = tool.askedAboutDeck();
    const failure = await tool.saveRoundChanges(deck, placement);
    if (failure !== null) {
      sendSaveMenu({ type: "failed", message: failure });
      return;
    }
    const wentOn = !tool.stillFor(about) || tool.isReading();
    const committed = !wentOn && (await tool.commitText(text, placement)).status !== "superseded";
    sendSaveMenu({ type: "finished" });
    if (committed && isOnScreen()) router.push(savedDeckUrl(open.code, slug));
  }

  /** The round's Save on a deck that isn't saved yet: the sheet, over the step the player is on. */
  function openRoundSave() {
    if (!analysis) return;
    const choice = tool.saveChoice();
    const name = saves.earlierSave(journey.deck)?.name ?? choice.name ?? suggestedDeckName(analysis);
    setSheet({ name, isPrivate: choice.isPrivate });
  }

  /** What the sheet saves, as the page holds it when Save is pressed. */
  function sheetDeck(): SheetDeck | null {
    const deck = journey.deck;
    if (!deck || !analysis) return null;
    return {
      deck,
      bracket: tool.bracketOverride,
      original: tool.originalOf(deck),
      statChoices: tool.statChoices,
      budget: tool.budget,
      competitive: tool.competitive,
      printings: tool.printingsFor(deck),
      placement: placementIn(saves.roundPlacement(), deck),
    };
  }

  /**
   * Save as copy: the round's result as a new deck, leaving the open one as it is. The round goes on; the copy is a
   * link away. Saving never touches the collection. The copy starts as a duplicate of the open deck, which carries the
   * marks of the cards the app placed (T135; the tool doesn't hold them for a reopened deck), and its visibility; the
   * round's result is then saved into it. Should that save fail, the duplicate stays as the open deck was.
   */
  async function saveCopy() {
    const deck = journey.deck;
    const open = tool.openDeck;
    if (!deck || !open || !analysis || saveMenu.status === "saving") return;
    sendSaveMenu({ type: "pressed", action: "copy" });
    const name = `${open.name} (copy)`.slice(0, MAX_DECK_NAME_CHARS);
    const { actions } = getApis();
    const duplicate = await actions.duplicateDeck({ deckId: open.deckId, name });
    if (!duplicate.ok) {
      sendSaveMenu({ type: "failed", message: duplicate.error.message });
      return;
    }
    const result = await actions.saveDeck({
      deckId: duplicate.data.deckId,
      name,
      deck,
      isPublic: true,
      ...(tool.bracketOverride === null ? {} : { bracket: tool.bracketOverride }),
      ...(tool.competitive ? { competitive: true } : {}),
      original: analysis.deck,
      statChoices: tool.statChoices,
      ...(tool.budget ? { budget: tool.budget } : {}),
      printings: tool.printingsFor(deck),
      ...placementIn(saves.roundPlacement(), deck),
    });
    sendSaveMenu(
      result.ok ? { type: "copied", deck: deckKey(deck), name, code: result.data.code } : { type: "failed", message: result.error.message },
    );
  }

  /** What became of the last Buy press's save: the open deck's own status when one is open. */
  function buySaveState(): BuySaveState {
    const open = tool.openDeck;
    if (!open) return analysis ? saves.buySaveFor(commandersOf(analysis), slug) : { status: "idle" };
    if (!open.bought) return { status: "idle" };
    return open.status === "saved" ? { status: "saved", href: editorUrl(open.code, slug) } : open;
  }

  /**
   * The round's Buy (T102): a signed-in player's deck is saved to My Decks as the cart opens (owner, 2026-11-18). An open
   * deck takes the round's deck as an auto-save; otherwise the first press saves a new deck and later presses, the built
   * page's included, update it. The round goes on either way. Signed out, nothing is saved.
   */
  async function saveForBuy() {
    if (!signedIn) return;
    const deck = journey.deck;
    if (!deck || !analysis) return;
    if (tool.openDeck) {
      tool.saveRoundDeck(deck, saves.roundPlacement());
      return;
    }
    const { name, isPrivate } = tool.saveChoice();
    await saves.writeBuyDeck(tool.slotNow(), commandersOf(analysis), name ?? suggestedDeckName(analysis), {
      deck,
      ...(isPrivate ? { isPublic: false } : {}),
      ...(tool.bracketOverride === null ? {} : { bracket: tool.bracketOverride }),
      ...(tool.competitive ? { competitive: true } : {}),
      original: analysis.deck,
      statChoices: tool.statChoices,
      ...(tool.budget ? { budget: tool.budget } : {}),
      placement: placementIn(saves.roundPlacement(), deck),
    });
  }

  const roundSave: RoundSave = tool.openDeck
    ? {
        kind: "open",
        deckName: tool.openDeck.name,
        onSaveChanges: () => void saveChanges(),
        onSaveCopy: () => void saveCopy(),
        menu: saveMenu,
        copyHref: (code) => editorUrl(code, slug),
      }
    : { kind: "new", onSave: openRoundSave };

  return {
    slug,
    roundSave,
    /** Save changes is on its way. */
    savingChanges: saveMenu.status === "saving" && saveMenu.action === "changes",
    sheet: sheet && { start: sheet, read: sheetDeck, close: () => setSheet(null) },
    openSheet: openRoundSave,
    saveForBuy,
    buySaved: buySaveState(),
  };
}
