"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { CardId } from "@mtg/core/contract";
import { checklistProgress, parseFoundIds, serializeFoundIds, toggleFoundId, type ChecklistLine } from "@mtg/core/journey";

/** Each deck's found cards are kept in this browser under this prefix and the deck's code (never synced). */
const FOUND_KEY_PREFIX = "mtg-deck-rec:assemble-found:";

const storageKey = (code: string) => `${FOUND_KEY_PREFIX}${code}`;

/** The stored value per deck as last written on this page: it stands in when storage is blocked. */
const memory = new Map<string, string>();
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

/** Another tab finding cards on the same deck updates this one. */
function onStorage(event: StorageEvent) {
  if (event.key?.startsWith(FOUND_KEY_PREFIX)) {
    memory.delete(event.key.slice(FOUND_KEY_PREFIX.length));
    notify();
  }
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

function read(code: string): string {
  try {
    return localStorage.getItem(storageKey(code)) ?? "";
  } catch {
    return "";
  }
}

function write(code: string, value: string) {
  try {
    if (value === "") localStorage.removeItem(storageKey(code));
    else localStorage.setItem(storageKey(code), value);
  } catch {
    // Storage is blocked; the marks hold for this visit only.
  }
  memory.set(code, value);
  notify();
}

export interface AssembleChecklist {
  found: ReadonlySet<CardId>;
  /** Copies found: a line of four found counts four. */
  foundCount: number;
  /** Copies in the deck. */
  total: number;
  allFound: boolean;
  /** Finds a card (every copy of it), or unfinds it. */
  toggle: (id: CardId) => void;
  /** Nothing found. */
  reset: () => void;
}

/**
 * The Assemble checklist for one deck: which cards have been found, kept in this browser per deck code. The server and
 * the first render show nothing found, so hydration matches; ids no longer in the deck are dropped on the next write.
 * `lines` should keep its identity between renders.
 */
export function useAssembleChecklist(code: string, lines: readonly ChecklistLine[]): AssembleChecklist {
  // The raw stored string is the snapshot: a string compares by value, so an unchanged value never re-renders.
  const raw = useSyncExternalStore(
    subscribe,
    () => memory.get(code) ?? read(code),
    () => "",
  );
  const deckIds = useMemo(() => new Set(lines.map((line) => line.id)), [lines]);
  const foundIds = useMemo(() => parseFoundIds(raw, deckIds), [raw, deckIds]);
  const found = useMemo(() => new Set(foundIds), [foundIds]);
  const { found: foundCount, total } = useMemo(() => checklistProgress(lines, found), [lines, found]);

  return {
    found,
    foundCount,
    total,
    allFound: total > 0 && foundCount === total,
    toggle: (id) => write(code, serializeFoundIds(toggleFoundId(foundIds, id))),
    reset: () => write(code, ""),
  };
}
