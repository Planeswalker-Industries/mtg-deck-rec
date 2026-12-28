"use client";

import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { CardId, DeckAnalysis } from "@mtg/core/contract";
import { AT_THE_FORM, builtBuys, builtDeckOf, deckKey, hasUnsavedChanges, roundGateReducer, shownOpenDeck } from "@mtg/core/journey";
import { pendingSaveInput, type PendingSave } from "@mtg/core/parse";
import { CardPrintings } from "@/components/cards/card-printings";
import { useCollectionSource } from "@/components/collection/use-collection-source";
import { getApis } from "@/lib/api/client";
import { collectionCounts } from "@/lib/deck-collection";
import { takePendingSave } from "@/lib/pending-save";
import { RESUME_PARAM, RESUME_ROUND, RESUME_SAVE } from "@/lib/save-return";
import { useLiveReducer } from "@/lib/use-live-reducer";
import { useSignInReturn } from "@/lib/use-sign-in-return";
import { useDeckBuild } from "./build/use-deck-build";
import { useDeckJourney, type DeckJourney } from "./journey/use-deck-journey";
import { useCommanderLookup } from "./use-commander-lookup";
import { useDeckPrintings } from "./use-deck-printings";
import { savedDeckUrl, useDeckSaves } from "./use-deck-saves";
import { useDeckTool } from "./use-deck-tool";
import { useFormVisits } from "./use-form-visits";

/** A deck's commanders as one comparable value, to tell whether the deck lookup offer needs checking again. */
export const commandersOf = (analysis: DeckAnalysis) => analysis.deck.commanders.join(",");

/**
 * What the deck tool's pages share while the player goes between them: the deck in progress as it was read, its round, the
 * build and the collection. The layout over the pages holds it, so Tune deck and Back read nothing again. Each page draws
 * its own screen from it, and only the page on screen acts: Next keeps the others hidden, their effects off.
 */
function useSessionState() {
  const router = useRouter();
  const params = useSearchParams();
  const { source, setSource, refresh: refreshCollection, refreshing: collectionRefreshing } = useCollectionSource();
  /**
   * The journey as of the latest render. The tool is created first (the journey is built on its analysis) but tells
   * the journey when settings change, so it reaches it through this.
   */
  const journeyRef = useRef<DeckJourney | null>(null);
  const tool = useDeckTool(source, { onContextChange: (ctx) => journeyRef.current?.reload(ctx) ?? Promise.resolve() });
  const { analysis, context } = tool;
  // The art each card shows (v51): the decklist's own printing, else the collection's.
  const printings = useDeckPrintings(source, tool.listed);
  const deckBuild = useDeckBuild(tool.drafts, tool.buildOwnership, tool.leaveBuild);
  /** What stands between the paste form and the round: what was asked of the list, the warnings and the waits. */
  const gate = useLiveReducer(roundGateReducer, AT_THE_FORM);

  /**
   * The collection's copies (T091): the round's spend counts only cards the player doesn't own. Read whenever there is
   * a collection, and again when it changes; until they are in, the money slot stays empty.
   */
  const [ownedCopies, setOwnedCopies] = useState<{ source: typeof source; copies: ReadonlyMap<CardId, number> } | null>(null);
  /** A failed read of those copies, for the source it failed on: the built page says so and offers another try. */
  const [copiesFailed, setCopiesFailed] = useState<typeof source | null>(null);
  /** Bumped by that Retry, to read the copies again. */
  const [copiesAttempt, setCopiesAttempt] = useState(0);
  const wantsOwned = source.kind === "browser" || source.kind === "account";
  useEffect(() => {
    if (!wantsOwned) return;
    let live = true;
    void collectionCounts(source).then((read) => {
      if (!live) return;
      if (read.ok) setOwnedCopies({ source, copies: read.data });
      else setCopiesFailed(source);
    });
    return () => {
      live = false;
    };
  }, [wantsOwned, source, copiesAttempt]);
  const copies = ownedCopies?.source === source ? ownedCopies.copies : null;
  const copiesError = copies === null && copiesFailed === source;
  function retryCopies() {
    setCopiesFailed(null);
    setCopiesAttempt((n) => n + 1);
  }
  const owns = useCallback((cardId: CardId) => (copies?.get(cardId) ?? 0) > 0, [copies]);

  /** The build whose round is on, by key, with the cards it bought: the round counts them as spent. */
  const roundBuild = tool.build?.result ?? null;
  const built = useMemo(() => roundBuild && { key: deckKey(builtDeckOf(roundBuild)), cards: builtBuys(roundBuild) }, [roundBuild]);
  const journey = useDeckJourney({
    analysis,
    round: tool.round,
    context,
    lines: tool.lines,
    cut: tool.cut,
    resume: tool.keptRound,
    accountCode: tool.openDeck?.code,
    onRound: tool.keepRound,
    choices: tool.statChoices,
    owns,
    ownedCopies: copies,
    built,
  });
  useEffect(() => {
    journeyRef.current = journey;
  });
  const workingDeckKey = journey.deck ? deckKey(journey.deck) : null;

  const lookup = useCommanderLookup(tool.refreshRecommendations);
  /** The commanders the deck lookup offer was last checked for; a deckbuilder edit that changes them checks again. */
  const lookupCheckedFor = useRef<string | null>(null);
  /** Offers a deck lookup when the deck's commander has no play data, remembering which commanders it checked. */
  function checkLookup(checked: DeckAnalysis | null) {
    lookupCheckedFor.current = checked ? commandersOf(checked) : null;
    void lookup.check(checked);
  }
  /** The same, unless it was these commanders already. */
  function checkLookupOnce(checked: DeckAnalysis) {
    if (lookupCheckedFor.current !== commandersOf(checked)) checkLookup(checked);
  }

  /** Nothing is on the form or its round any more; what said something about the deck there goes with it. */
  function forgetRound() {
    lookup.reset();
    lookupCheckedFor.current = null;
    gate.send({ type: "cleared" });
  }
  /** Empties the tool: the decklist box, the deck and everything built on it. */
  function clearAll() {
    tool.clearDeck();
    forgetRound();
  }
  const formVisits = useFormVisits();
  /**
   * The paste form came on screen, at the visit `id`. A link to it (the menu's, say) asks for a new deck: the one in the
   * round is put down, and offered back as the last visit's is. The tool's own ways there (`own`), and Back, leave it.
   * `bringsDeck`: the link names one of its own.
   */
  function arriveAtForm(id: string, { own, bringsDeck }: { own: boolean; bringsDeck: boolean }) {
    const came = formVisits.arrive(id, tool.holdsDeck());
    if (came === "again") return;
    if (came === "byLink" && !own && tool.holdsDeck()) {
      tool.putDown();
      forgetRound();
    }
    // A fresh form offers back only a deck this browser alone holds; a saved one waits in My decks.
    if (!bringsDeck && tool.isEmpty()) tool.restoreLastDeck({ unsavedOnly: !own });
  }

  const signedIn = source.kind === "account" || (source.kind !== "loading" && source.signedIn);
  const saves = useDeckSaves({ tool, journey, signedIn });
  /*
   * Back from signing in to save (?resume=save), on whichever page the player saved from: the deck they asked to save was
   * kept in this browser, so it is saved to the account now and opened. Their collection needs nothing here: a browser
   * collection moves to the account on its own at sign-in. Waits until the collection source knows they are signed in; a
   * player who came back signed out keeps the stash for their next try.
   */
  const cameToSave = params.get(RESUME_PARAM) === RESUME_SAVE;
  const { state: returnedSave } = useSignInReturn({
    asked: cameToSave,
    signedIn,
    take: takePendingSave,
    run: async (pending: PendingSave) => {
      const r = await getApis().actions.saveDeck(pendingSaveInput(pending));
      if (!r.ok) {
        saves.lostAfterSignIn(r.error.message);
        return r.error.message;
      }
      saves.keptAfterSignIn(pending, r.data);
      router.replace(savedDeckUrl(r.data.code));
      return null;
    },
  });

  return {
    source,
    setSource,
    collectionLoaded: source.kind !== "loading",
    refreshCollection,
    collectionRefreshing,
    signedIn,
    copies,
    copiesError,
    retryCopies,
    owns,
    tool,
    printings,
    /** "Use my collection", one setting for both start screens and the round after them; off without a collection. */
    collectionOn: tool.collectionMode !== null && tool.collectionMode !== "off",
    gate,
    deckBuild,
    journey,
    workingDeckKey,
    /** The round has moved on from what the open saved deck holds: it must not say "Saved", and leaving asks first. */
    unsaved: hasUnsavedChanges(tool.openDeck, workingDeckKey),
    openDeck: shownOpenDeck(tool.openDeck, workingDeckKey),
    lookup,
    checkLookup,
    checkLookupOnce,
    clearAll,
    openForm: formVisits.open,
    leaveForm: formVisits.leave,
    isFormForRound: formVisits.isForRound,
    arriveAtForm,
    saves,
    /** The save they signed in for is on its way: the page it was asked on waits for the deck's own. */
    isFinishingSave: returnedSave.status === "running" || (cameToSave && returnedSave.status === "done"),
  };
}

export type DeckSession = ReturnType<typeof useSessionState>;

const DeckSessionContext = createContext<DeckSession | null>(null);

/** The session of the page's layout (`app/(deck-tool)/layout.tsx`). */
export function useDeckSession(): DeckSession {
  const session = use(DeckSessionContext);
  if (!session) throw new Error("A deck tool page is outside DeckSessionProvider.");
  return session;
}

function Session({ children }: { children: ReactNode }) {
  const session = useSessionState();
  return (
    <DeckSessionContext value={session}>
      <CardPrintings printings={session.printings}>{children}</CardPrintings>
    </DeckSessionContext>
  );
}

/**
 * Next keeps the deck tool alive while the player is elsewhere (Activity), so a link to it would land back on the deck
 * they were working on. Coming in by a fresh link (a push, not Back) starts a new session instead; going between its pages
 * doesn't, as the layout's id stays the same. The one exception is the tool's own way back (`?resume=round`, after a
 * collection import), which carries on with the deck. The deck they left stays in this browser's storage, and a saved one
 * stays in their account.
 */
export function DeckSessionProvider({ children }: { children: ReactNode }) {
  const { bfcacheId } = useRouter();
  const resumeRound = useSearchParams().get(RESUME_PARAM) === RESUME_ROUND;
  const [seen, setSeen] = useState(bfcacheId);
  const [session, setSession] = useState(bfcacheId);
  if (seen !== bfcacheId) {
    setSeen(bfcacheId);
    if (!resumeRound) setSession(bfcacheId);
  }
  return <Session key={session}>{children}</Session>;
}
