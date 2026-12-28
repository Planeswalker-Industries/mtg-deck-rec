"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { StatChoices } from "@mtg/core/contract";
import { builtDeckOf, builtPlacement, builtRequest, readyBuild, withUpgrades, type ReadyBuild } from "@mtg/core/journey";
import { deckNameFor, type SheetDeck } from "@/components/decks/save-deck-sheet";
import { OpenDeckBar } from "@/components/decks/open-deck-bar";
import { PageLoading } from "@/components/ui/page-loading";
import { SHEET_STACK } from "@/components/ui/sheet";
import { buildFormHref, buildImportHref } from "@/lib/build-return";
import { BUILD_DECK_HREF, BUILT_DECK_HREF, ROUND_HREF, START_PARAM, START_SAVE } from "@/lib/constants";
import { useOnScreen } from "@/lib/use-on-screen";
import { useDeckSession } from "../deck-session";
import { NewDeckSheet, type SheetStart } from "../new-deck-sheet";
import { FINISHING_SAVE_COPY, ImportedFrom, ReadingFailure, ReadingIssues, SaveFailure } from "../reading-notes";
import { ShuffleDeck } from "../shuffle-deck";
import { BUILDING_COPY, BuildView, OPENING_COPY } from "./build-view";
import { useBuiltUpgrades } from "./use-built-upgrades";

/** A build's commanders as `commandersOf` gives a deck's, so the deck its Buy saved is the one the round's Buy and Save write to. */
const builtCommandersOf = (build: ReadyBuild) => build.result.commanderKey.commanders.map((c) => c.id).join(",");

/**
 * The page at /build/deck: the deck being built, or built. A reload, or a link to it, brings back the one this browser kept,
 * and without one it goes to the form. `topdeck`: TopDeck.gg's decks count in the play rates, for its credit line.
 */
export function BuiltDeckPage({ topdeck }: { topdeck: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const session = useDeckSession();
  const { tool, deckBuild, journey, gate, saves, copies, collectionLoaded, collectionOn } = session;
  const { analysis, context } = tool;
  const isOnScreen = useOnScreen();
  const { state } = deckBuild;
  const ready = readyBuild(state);

  const missing = state.status === "none";
  useEffect(() => {
    if (!missing || !collectionLoaded) return;
    if (!deckBuild.restore(tool.ownedOnly)) router.replace(BUILD_DECK_HREF);
    // The build's own functions are new with every render; its state moves on once the build is back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing, collectionLoaded]);

  /** The built deck's Upgrades: the round's picks, on the page the deck was built on. */
  const upgrades = useBuiltUpgrades({
    build: ready,
    journey,
    analysis,
    context,
    choices: tool.statChoices,
    kept: deckBuild.round,
    onTake: () => tool.takeBuild({ asBuilt: true }),
  });

  /** The Save sheet, with the answers the deck's lines took. */
  const [sheet, setSheet] = useState<(SheetStart & { statChoices: StatChoices }) | null>(null);
  function openSave(statChoices: StatChoices) {
    if (!ready) return;
    const { result } = ready;
    const choice = tool.saveChoice("built");
    const name =
      saves.earlierSave(builtDeckOf(withUpgrades(result, upgrades.picks)))?.name ??
      choice.name ??
      deckNameFor(result.commanderKey.commanders);
    setSheet({ name, isPrivate: choice.isPrivate, statChoices });
  }
  /** What the sheet saves, as the page holds it when Save is pressed. */
  function sheetDeck(): SheetDeck | null {
    if (!ready || !sheet) return null;
    const { request, result, upgrade } = ready;
    const { picks } = upgrades;
    return {
      deck: builtDeckOf(withUpgrades(result, picks)),
      ...(picks.length > 0 ? { original: builtDeckOf(result) } : {}),
      bracket: request.bracket,
      competitive: request.competitive ?? false,
      statChoices: sheet.statChoices,
      budget: upgrade?.budget ?? request.budget,
      placement: builtPlacement(result, picks),
    };
  }

  // Home's "Save deck" (`start=save`): saving starts once the deck is back.
  const savesOnArrival = params.get(START_PARAM) === START_SAVE;
  const arrived = useRef(false);
  const isReady = ready !== null;
  useEffect(() => {
    if (!savesOnArrival || !ready || !collectionLoaded || arrived.current) return;
    arrived.current = true;
    window.history.replaceState(null, "", BUILT_DECK_HREF);
    // As the page's own Save deck: unanswered collection lines don't hold a save back.
    const choices = ready.request.choices ?? {};
    queueMicrotask(() => openSave(choices));
    // Once per visit, when the built deck is back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savesOnArrival, isReady, collectionLoaded]);

  /** Buy: the deck as shown, with the answers its lines took, saved before any round and with the build as its original. */
  function buy(statChoices: StatChoices) {
    if (!ready) return;
    const { request, result, upgrade } = ready;
    const { picks } = upgrades;
    const budget = upgrade?.budget ?? request.budget;
    void saves.writeBuyDeck("built", builtCommandersOf(ready), deckNameFor(result.commanderKey.commanders), {
      deck: builtDeckOf(withUpgrades(result, picks)),
      ...(tool.saveChoice("built").isPrivate ? { isPublic: false } : {}),
      bracket: request.bracket,
      ...(request.competitive ? { competitive: true } : {}),
      original: builtDeckOf(result),
      statChoices,
      ...(budget ? { budget } : {}),
      placement: builtPlacement(result, picks),
    });
  }

  /** The build whose decklist Tune deck couldn't read. */
  const [unread, setUnread] = useState<ReadyBuild | null>(null);
  /** The round's page is on its way. */
  const [leaving, startLeaving] = useTransition();
  /** Tune deck: the built deck's round, card by card. The opening shuffle stays up until its first step has its cards. */
  async function tune() {
    setUnread(null);
    const taken = await tool.takeBuild();
    if (!taken) setUnread(ready);
    // A build asked for meanwhile has the screen, or the player went elsewhere: this round must not take it.
    if (!taken || readyBuild(deckBuild.now()) !== ready || !isOnScreen()) return;
    deckBuild.wentOn();
    // Nothing asked of a pasted list is this deck's.
    gate.send({ type: "cleared" });
    startLeaving(() => router.push(ROUND_HREF));
    session.checkLookupOnce(taken);
  }

  if (session.isFinishingSave) return <PageLoading shape="book" {...FINISHING_SAVE_COPY} view="build" />;
  if (state.status === "none") return <PageLoading shape="book" {...BUILDING_COPY} view="build" />;

  const request = builtRequest(state);
  const formSettings = { bracket: request.bracket, competitive: request.competitive ?? false };
  const fromCollection = collectionOn;
  /** The deck was fitted from the list read last. Otherwise what was read is another deck, and says nothing here. */
  const isFitted = request.list !== undefined;
  return (
    <div className={SHEET_STACK}>
      <SaveFailure />
      {isFitted && session.openDeck && <OpenDeckBar deck={session.openDeck} onClose={tool.closeSavedDeck} />}
      <BuildView
        state={state}
        upgrades={upgrades}
        topdeck={topdeck}
        collectionImportHref={buildImportHref({ ...formSettings, commanders: request.commanders })}
        collectionSetAside={tool.collectionMode !== null && !collectionOn}
        ownedCopies={ready?.fromCollection ? (copies ?? undefined) : null}
        onRetryOwnedCopies={session.copiesError ? session.retryCopies : null}
        onBuy={buy}
        buySaved={ready ? saves.buySaveFor(builtCommandersOf(ready), ready.result.commanderKey.commanders[0]?.slug) : { status: "idle" }}
        onBracket={(bracket) => void deckBuild.build({ ...request, bracket })}
        onCompetitive={(competitive) => void deckBuild.build({ ...request, competitive })}
        onChoice={deckBuild.choose}
        onInclude={deckBuild.include}
        onUpgrade={tune}
        onSave={openSave}
        onPickAnother={() => {
          if (!request.list) {
            router.push(buildFormHref({ ...formSettings, commanders: [], fromCollection }));
            return;
          }
          // A fitted list goes back to the list. The built deck read for Upgrades must not take its place in the box, nor is
          // the player asked whether to go on with it.
          tool.leaveBuild();
          gate.send({ type: "waved" });
          session.openForm("list");
        }}
        // The picked commander stays, so the form opens on it with the amounts.
        onChangeBudget={() =>
          router.push(buildFormHref({ ...formSettings, commanders: request.commanders, fromCollection, amounts: true }))
        }
      />
      {isFitted && <ImportedFrom />}
      {(upgrades.failed || (ready !== null && unread === ready)) && <ReadingFailure />}
      {isFitted && <ReadingIssues />}
      {sheet && (
        <NewDeckSheet
          start={sheet}
          slot="built"
          returnTo={() => BUILT_DECK_HREF}
          slug={ready?.result.commanderKey.commanders[0]?.slug}
          read={sheetDeck}
          onClose={() => setSheet(null)}
        />
      )}
      {leaving && <ShuffleDeck {...OPENING_COPY} loader />}
    </div>
  );
}
