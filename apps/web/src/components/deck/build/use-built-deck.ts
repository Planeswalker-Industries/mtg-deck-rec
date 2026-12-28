"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import type { OwnershipInput, StatChoices } from "@mtg/core/contract";
import {
  builtDeckView,
  readyBuild,
  wantsBuiltAddress,
  type BuildRequest,
  type BuiltDeckAsk,
  type BuiltDeckView,
  type ReadyBuild,
} from "@mtg/core/journey";
import { loadBuiltDeck, saveBuiltDeck } from "@/lib/built-deck";
import { BUILD_DECK_HREF, START_BUILD, START_PARAM, START_SAVE } from "@/lib/constants";
import { RESUME_BUILD, RESUME_PARAM } from "@/lib/pending-save";
import type { BuildState, useDeckBuild } from "./use-deck-build";

/** A new address for the page on screen: the tool stays mounted and no history entry is added. */
const replaceAddress = (url: string) => window.history.replaceState(null, "", url);

/** What the address asks of the built deck, and so where the built deck is for the player. */
export interface BuiltDeckAt {
  asks: BuiltDeckAsk;
  view: BuiltDeckView;
}

/**
 * The built deck against the address: `?resume=build` is a ready build's own, which is where it is shown once the player has
 * gone on into the round, and `start=build` asks for the picked commander to be built at once. `hasPick`: a commander is
 * picked, so there is something to build.
 */
export function useBuiltDeckAt(state: BuildState, hasPick: boolean): BuiltDeckAt {
  const pathname = usePathname();
  const params = useSearchParams();
  const asks: BuiltDeckAsk =
    params.get(RESUME_PARAM) === RESUME_BUILD
      ? "kept"
      : params.get(START_PARAM) === START_BUILD && pathname === BUILD_DECK_HREF && hasPick
        ? "new"
        : null;
  return { asks, view: builtDeckView(state, asks) };
}

/**
 * Keeps the built deck across reloads, Back and links: a ready build is stored in this browser and takes its own address,
 * and what the address asks for is brought to the screen. Asking for saving to start is `useSaveOnArrival`'s. Returns the
 * way back to the form.
 */
export function useBuiltDeck({
  deckBuild,
  at: { asks, view },
  collectionLoaded,
  ownership,
  buildReady,
  onRestored,
  onBuild,
}: {
  deckBuild: ReturnType<typeof useDeckBuild>;
  at: BuiltDeckAt;
  collectionLoaded: boolean;
  /** The collection as a build takes it, for one that was built from it. */
  ownership: OwnershipInput | null;
  /** The linked commander is picked and the settings it is built with are known. */
  buildReady: boolean;
  onRestored: (request: BuildRequest) => void;
  /** Builds the picked commander; false when the settings don't allow it, which leaves the form. */
  onBuild: () => boolean;
}): { leave: () => void } {
  const pathname = usePathname();
  const params = useSearchParams();
  const { state } = deckBuild;
  const ready = readyBuild(state);

  function leave() {
    deckBuild.leave();
    if (params.get(RESUME_PARAM) === RESUME_BUILD || params.get(START_PARAM) !== null) replaceAddress(pathname);
  }

  /** The build this browser holds: one brought back from there is not written again, which would date it today. */
  const stored = useRef<ReadyBuild | null>(null);
  useEffect(() => {
    if (!ready || stored.current === ready) return;
    stored.current = ready;
    saveBuiltDeck(ready);
  }, [ready]);

  const wantsAddress = wantsBuiltAddress(state, asks);
  useEffect(() => {
    if (wantsAddress) replaceAddress(`${pathname}?${RESUME_PARAM}=${RESUME_BUILD}`);
  }, [wantsAddress, pathname]);

  const left = state.status === "left";
  useEffect(() => {
    if (left && asks === null) deckBuild.addressCleared();
    // The build's own functions are new with every render; the state is what this waits on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left, asks]);

  useEffect(() => {
    if (view !== "restoring" || !collectionLoaded) return;
    const kept = loadBuiltDeck();
    if (!kept) {
      leave();
      return;
    }
    const build: ReadyBuild = { ...kept, context: { ...kept.context, ownership: kept.fromCollection ? ownership : null } };
    stored.current = build;
    deckBuild.restore(build);
    onRestored(build.request);
    // The callbacks are new every render; the view moves on once the build is back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, collectionLoaded]);

  useEffect(() => {
    // Read as it is now: a page brought back runs its effects again, and must not build twice.
    if (!buildReady || builtDeckView(deckBuild.now(), asks) !== "starting") return;
    if (!onBuild()) leave();
    // When the settings are in; the build that starts moves the view on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, buildReady]);

  return { leave };
}

/**
 * A link to the built deck that asks for saving to start (`start=save`, Home's "Save deck"), once it is back. Apart from
 * `useBuiltDeck` so the tool can call it below the function that saves.
 */
export function useSaveOnArrival({
  build,
  collectionLoaded,
  onSave,
}: {
  build: ReadyBuild | null;
  collectionLoaded: boolean;
  onSave: (choices: StatChoices) => void;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const wanted = params.get(START_PARAM) === START_SAVE && params.get(RESUME_PARAM) === RESUME_BUILD;
  const isReady = build !== null;
  const started = useRef(false);
  useEffect(() => {
    if (!wanted || !build || !collectionLoaded || started.current) return;
    started.current = true;
    replaceAddress(`${pathname}?${RESUME_PARAM}=${RESUME_BUILD}`);
    // As the built page's own Save deck: unanswered collection lines don't hold a save back.
    onSave(build.request.choices ?? {});
    // Once per visit, when the built deck is back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, isReady, collectionLoaded]);
}
