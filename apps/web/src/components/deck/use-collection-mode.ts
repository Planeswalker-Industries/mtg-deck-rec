"use client";

import { useMemo, useRef, useState } from "react";
import type { DeckBudget, DeckId } from "@mtg/core/contract";
import { settingForBudget } from "@mtg/core/scoring";
import type { CollectionSource } from "@/components/collection/use-collection-source";
import { sessionOwnership } from "@/lib/collection-ownership";
import { readCollectionMode, writeCollectionMode, type CollectionMode, type CollectionUse } from "./deck-context";

/** "Use my collection" on the deck tool: the player's setting, and the collection as suggestions are asked for with it. */
export function useCollectionMode(source: CollectionSource) {
  const [mode, setMode] = useState<CollectionMode>(readCollectionMode);
  /** The setting as of this handler: a budget and the setting can both change in one. */
  const latest = useRef<CollectionMode>(mode);
  function choose(next: CollectionMode) {
    latest.current = next;
    setMode(next);
    writeCollectionMode(next);
  }
  /**
   * The collection applies on this visit even where the player last turned it off (a Discover result's Build link). Nothing
   * is remembered until they change the setting themselves.
   */
  function applyCollection() {
    if (latest.current !== "off") return;
    latest.current = "first";
    setMode("first");
  }
  /**
   * Moves the collection setting to the one a budget asks for (`settingForBudget`, owner 2026-12-09): a $0 field is
   * owned only, and any other budget lifts owned only to owned first. Returns the setting it leaves.
   */
  function followBudget(budget: DeckBudget | undefined): CollectionMode {
    const setting = settingForBudget(budget, latest.current);
    if (setting !== latest.current) choose(setting);
    return setting;
  }
  const browserCollection = source.kind === "browser" ? source.collection : null;
  const browserOwnership = useMemo(() => (browserCollection ? sessionOwnership(browserCollection) : null), [browserCollection]);
  const hasCollection = source.kind === "browser" || source.kind === "account";
  /**
   * A collection mode needs a collection; without one the choice is kept but not applied. A browser collection sends its card
   * ids and aligned quantities; an account collection is read on the server, with the open deck named (`openId`) so the
   * copies it holds count as its own rather than as a conflict.
   */
  const ownershipFor = (mode: CollectionMode, openId: DeckId | null): CollectionUse | null => {
    if (mode === "off") return null;
    if (browserOwnership) return { ownership: browserOwnership, mode };
    if (source.kind !== "account") return null;
    return { ownership: { kind: "account", ...(openId ? { deckId: openId } : {}) }, mode };
  };

  return {
    mode,
    modeNow: () => latest.current,
    choose,
    applyCollection,
    followBudget,
    hasCollection,
    ownershipFor,
  };
}
