"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import type { OwnershipInput, StatChoices } from "@mtg/core/contract";
import { loadBuiltDeck, saveBuiltDeck } from "@/lib/built-deck";
import { BUILD_DECK_HREF, START_BUILD, START_PARAM, START_SAVE } from "@/lib/constants";
import { RESUME_BUILD, RESUME_PARAM } from "@/lib/pending-save";
import type { BuildRequest, BuildState, useDeckBuild } from "./use-deck-build";

/** A new address for the page on screen: the tool stays mounted and no history entry is added. */
const replaceAddress = (url: string) => window.history.replaceState(null, "", url);

type ReadyState = Extract<BuildState, { status: "ready" }>;

/** Whether the built deck is what is on screen: not yet left for its round, or back at its own address. */
export const builtOnScreen = (state: BuildState, parked: boolean, resume: string | null): boolean =>
  state.status !== "idle" && (!parked || resume === RESUME_BUILD);

/**
 * The built deck across reloads, Back and links. A ready build is kept in this browser and takes its own address
 * (`?resume=build`), which is where it is shown once the player has gone on into the round. A link may also ask for the
 * commander to be built at once (`start=build`); asking for saving to start is `useSaveOnArrival`'s.
 */
export function useBuiltDeck({
  deckBuild,
  collectionLoaded,
  ownership,
  buildReady,
  hasPick,
  onRestored,
  onBuild,
}: {
  deckBuild: ReturnType<typeof useDeckBuild>;
  collectionLoaded: boolean;
  /** The collection as a build takes it, for one that was built from it. */
  ownership: OwnershipInput | null;
  /** The linked commander is picked and the settings it is built with are known. */
  buildReady: boolean;
  /** A commander is picked, so there is something to build at once. */
  hasPick: boolean;
  onRestored: (request: BuildRequest) => void;
  /** Builds the picked commander; false when the settings don't allow it, which leaves the form. */
  onBuild: () => boolean;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const atBuilt = params.get(RESUME_PARAM) === RESUME_BUILD;
  const start = params.get(START_PARAM);
  const { state, parked } = deckBuild;
  /** The player left this built deck for the form; its address must not bring it straight back. */
  const [left, setLeft] = useState(false);
  if (left && !atBuilt) setLeft(false);

  const kept = useRef<BuildState | null>(null);
  useEffect(() => {
    if (state.status !== "ready" || kept.current === state) return;
    kept.current = state;
    saveBuiltDeck(state);
  }, [state]);

  useEffect(() => {
    if (state.status === "ready" && !parked && !atBuilt) replaceAddress(`${pathname}?${RESUME_PARAM}=${RESUME_BUILD}`);
  }, [state.status, parked, atBuilt, pathname]);

  const restoring = atBuilt && state.status === "idle" && !left;
  useEffect(() => {
    if (!restoring || !collectionLoaded) return;
    const stored = loadBuiltDeck();
    if (!stored) {
      replaceAddress(pathname);
      return;
    }
    const ready: ReadyState = { ...stored, context: { ...stored.context, ownership: stored.fromCollection ? ownership : null } };
    kept.current = ready;
    deckBuild.restore(ready);
    onRestored(ready.request);
    // The callbacks are new every render; `restoring` turns off once the build is back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoring, collectionLoaded]);

  const building = start === START_BUILD && pathname === BUILD_DECK_HREF && state.status === "idle" && hasPick;
  const built = useRef(false);
  useEffect(() => {
    if (!building || !buildReady || built.current) return;
    built.current = true;
    if (!onBuild()) replaceAddress(pathname);
    // Once per visit, when the settings are in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [building, buildReady]);

  return {
    /** The built deck is what is on screen. */
    shown: builtOnScreen(state, parked, params.get(RESUME_PARAM)),
    /** A build is on its way to the screen (kept, or asked for by the link), so the form stays out of sight. */
    preparing: restoring || building,
    /** Back to the form from the built deck. */
    leave() {
      setLeft(true);
      if (atBuilt || start !== null) replaceAddress(pathname);
      deckBuild.reset();
    },
  };
}

/**
 * A link to the built deck that asks for saving to start (`start=save`, Home's "Save deck"), once it is back. Apart from
 * `useBuiltDeck` so the tool can call it below the function that saves.
 */
export function useSaveOnArrival({
  state,
  collectionLoaded,
  onSave,
}: {
  state: BuildState;
  collectionLoaded: boolean;
  onSave: (choices: StatChoices) => void;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const wanted = params.get(START_PARAM) === START_SAVE && params.get(RESUME_PARAM) === RESUME_BUILD;
  const started = useRef(false);
  useEffect(() => {
    if (!wanted || state.status !== "ready" || !collectionLoaded || started.current) return;
    started.current = true;
    replaceAddress(`${pathname}?${RESUME_PARAM}=${RESUME_BUILD}`);
    // As the built page's own Save deck: unanswered collection lines don't hold a save back.
    onSave(state.request.choices ?? {});
    // Once per visit, when the built deck is back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, state.status, collectionLoaded]);
}
