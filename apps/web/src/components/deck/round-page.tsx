"use client";

import { useEffect, useRef } from "react";
import type { Route } from "next";
import { useSearchParams } from "next/navigation";
import type { CardId } from "@mtg/core/contract";
import { needsCommanderPick } from "@mtg/core/commander";
import { OpenDeckBar } from "@/components/decks/open-deck-bar";
import { PageLoading } from "@/components/ui/page-loading";
import { SHEET_STACK } from "@/components/ui/sheet";
import { ROUND_DECK_PARAM, savedRoundHref, START_PARAM, START_SAVE } from "@/lib/constants";
import { ROUND_RETURN_HREF } from "@/lib/pending-save";
import { RESUME_DECK, RESUME_PARAM } from "@/lib/save-return";
import { useResetWhenHidden } from "@/lib/use-reset-when-hidden";
import { OPENING_COPY } from "./build/build-view";
import { CommanderLookupSheet } from "./commander-lookup";
import { CommanderPick } from "./commander-pick";
import { useDeckSession } from "./deck-session";
import { FINISHING_SAVE_COPY, ImportedFrom, ReadingFailure, ReadingIssues, SaveFailure } from "./reading-notes";
import { RoundScreen } from "./round-screen";
import { UnsavedGuard } from "./unsaved-guard";
import type { SubmitRead } from "./use-deck-reading";
import { useRoundStart } from "./use-round-start";

/**
 * Brings a deck to a round's page that has none: the saved one its link names, or after a reload the one this browser kept.
 * Without one, and for a list that isn't ready for its round, the form takes the page's place. The kept deck was let through
 * its warnings before, so none is asked again.
 *
 * `offered`: Home's Continue (`?resume=deck`), for the deck Home showed. That one may never have had a round, so it starts
 * as a list that was just read does (`startRound`), and "Save deck" (`start=save`) goes with it if the form has to ask.
 */
function useRoundArrival({ code, offered, startRound }: { code: string | null; offered: boolean; startRound: (read: SubmitRead) => void }) {
  const params = useSearchParams();
  const { tool, gate, collectionLoaded, checkLookup, openForm } = useDeckSession();
  const { status } = tool.reading;
  const isMissing = tool.analysis === null && status !== "reading";
  /** The deck is on its way: a read that is let go as the player leaves, and asked for again when they are back. */
  const isOpening = useRef(false);
  useResetWhenHidden(() => {
    if (!isOpening.current) return;
    isOpening.current = false;
    tool.cancelRead();
  });

  useEffect(() => {
    // The collection first, so owned-only suggestions apply from the first load.
    if (!isMissing || !collectionLoaded) return;
    // A list that couldn't be read, or has lines that matched no card, is the form's to settle.
    if (status === "read" || status === "failed") {
      openForm(status === "read" ? "asks" : "sentBack");
      return;
    }
    const opening = code !== null ? tool.openSavedDeck(code) : tool.resumeRound({ offered });
    if (!opening) {
      openForm("sentBack");
      return;
    }
    isOpening.current = true;
    if (offered) gate.send({ type: "asked", asked: "analyze", thenSave: params.get(START_PARAM) === START_SAVE });
    void opening.then((r) => {
      if (r.ok && r.data.status === "superseded") return;
      isOpening.current = false;
      if (r.ok) {
        if (r.data.status !== "read") return;
        if (offered) startRound(r.data);
        else if (r.data.analysis) checkLookup(r.data.analysis);
        return;
      }
      // The deck from the last visit, in the box: the link failing shouldn't cost them their work.
      gate.send({ type: "refused", message: r.error.message });
      tool.restoreLastDeck();
      openForm("sentBack");
    });
    // Asked for once while none is there: the session's functions are new with every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMissing, collectionLoaded]);
}

/**
 * The page at /upgrade/deck: the round of the deck that was read, or first its commander, when the list names none we can
 * play. The form (`PasteFormPage`) brings the deck here, or Tune deck its build. `topdeck`: TopDeck.gg's decks count in the
 * play rates, for its credit line.
 */
export function RoundPage({ topdeck }: { topdeck: boolean }) {
  const params = useSearchParams();
  const code = params.get(ROUND_DECK_PARAM);
  const offered = code === null && params.get(RESUME_PARAM) === RESUME_DECK;
  const { tool, gate, openDeck, lookup, openForm, isFinishingSave } = useDeckSession();
  const { analysis, context } = tool;
  const { startRound } = useRoundStart("round");
  useRoundArrival({ code, offered, startRound });

  // A list read only to be fitted to the collection had no cuts asked for, and Back may lead to its round.
  useEffect(() => {
    tool.askForCuts();
    // As the page comes on screen, and for each deck on it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool.round]);

  /** The pencil: the form opens on the deck's own list, whatever was typed there before. */
  function editDecklist() {
    tool.boxDeck();
    openForm("edit");
  }

  /** The commander picker's choice (T138): the deck is read again with them, then its round starts as a pasted deck's does. */
  async function pickCommanders(picked: readonly CardId[]) {
    const outcome = await tool.pickCommanders(picked);
    if (outcome.status === "read") startRound(outcome);
  }

  if (isFinishingSave) return <PageLoading shape="art" {...FINISHING_SAVE_COPY} />;
  // A deck with a warning to answer, or its prices still being read, isn't shown yet.
  if (!analysis || offered || gate.state.status !== "form") return <PageLoading shape="art" {...OPENING_COPY} />;

  const picking = needsCommanderPick(analysis.issues);
  const openCode = tool.openDeck?.code ?? code;
  const returnHref = openCode ? savedRoundHref(openCode) : ROUND_RETURN_HREF;
  return (
    <div className={SHEET_STACK}>
      {/* With the deck bar, its menu names the open deck. */}
      {openDeck && picking && <OpenDeckBar deck={openDeck} onClose={tool.closeSavedDeck} />}
      <SaveFailure />
      <ImportedFrom />
      <ReadingFailure />
      <ReadingIssues picking={picking} />
      {picking && (
        <CommanderPick
          key={tool.round}
          candidates={analysis.commanderCandidates ?? []}
          issues={analysis.issues}
          onPick={pickCommanders}
          onEditList={editDecklist}
        />
      )}
      {context && (
        <RoundScreen
          analysis={analysis}
          context={context}
          topdeck={topdeck}
          collectionImportHref={`/collection/import?next=${encodeURIComponent(returnHref)}` as Route}
          onEditDecklist={editDecklist}
        />
      )}
      <CommanderLookupSheet lookup={lookup} />
      <UnsavedGuard />
    </div>
  );
}
