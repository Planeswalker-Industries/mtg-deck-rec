"use client";

import { useSyncExternalStore } from "react";
import { CARD_ANIMATIONS_KEY } from "./constants";

/**
 * Whether this browser animates cards: a dealt card turning over (`DealtCard`) and a card plate painting in or erasing
 * (`usePlateInk`). The account page's Card animations switch sets it. Off, both behave as under reduced motion: the face
 * shows at once and a plate comes or goes whole. When storage is blocked the choice lives in memory for this page load.
 */

/** Set once a write failed: from then on the in-memory copy is the truth for this page load. */
let memoryEnabled: boolean | undefined;

const listeners = new Set<() => void>();

/** Hears changes to the switch, from this tab or another (`useSyncExternalStore`). */
export function subscribeCardAnimations(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === CARD_ANIMATIONS_KEY || e.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Whether cards animate; on until the player turns them off. */
export function cardAnimationsEnabled(): boolean {
  if (memoryEnabled !== undefined) return memoryEnabled;
  try {
    return localStorage.getItem(CARD_ANIMATIONS_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setCardAnimationsEnabled(on: boolean): void {
  try {
    localStorage.setItem(CARD_ANIMATIONS_KEY, on ? "1" : "0");
    if (memoryEnabled !== undefined) memoryEnabled = on;
  } catch {
    memoryEnabled = on;
  }
  listeners.forEach((listener) => listener());
}

/** On before the browser has said otherwise: the default, and what the server renders. */
const serverEnabled = () => true;

/** `cardAnimationsEnabled` for a component, re-rendering when the switch changes. */
export function useCardAnimations(): boolean {
  return useSyncExternalStore(subscribeCardAnimations, cardAnimationsEnabled, serverEnabled);
}
