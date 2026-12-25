"use client";

import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

/** Where a letter is something being written, or belongs to what is open, not a command. */
const NOT_HERE = "input, textarea, select, [contenteditable], [role=dialog], [role=menu], [role=listbox]";
const OPEN_LAYER = "[role=dialog], [role=menu]";
const OFF_KEY = "spellchasm:admin:list-keys-off";
const listeners = new Set<() => void>();

function keysOn(): boolean {
  try {
    return localStorage.getItem(OFF_KEY) === null;
  } catch {
    // Storage is blocked: the keys stay on.
    return true;
  }
}

/** Whether single-letter keys work the lists, and the switch for them: they can be pressed by accident, or by speech input. */
export function useListKeysOn(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    keysOn,
    () => true,
  );
  const set = (next: boolean) => {
    try {
      if (next) localStorage.removeItem(OFF_KEY);
      else localStorage.setItem(OFF_KEY, "1");
    } catch {
      // Storage is blocked: nothing to remember the choice with.
    }
    listeners.forEach((listener) => listener());
  };
  return [on, set];
}

/**
 * Single-key commands for working through a list (J and K to walk it, E to resolve). They sleep while something is being
 * typed, while a dialog or a menu is open and with a modifier held, and can be switched off in the jump palette.
 */
export function useKeys(commands: Partial<Record<string, (() => void) | undefined>>) {
  const run = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || !keysOn()) return;
    if (event.target instanceof Element && event.target.closest(NOT_HERE)) return;
    if (document.querySelector(OPEN_LAYER)) return;
    const command = commands[event.key.toLowerCase()];
    if (!command) return;
    event.preventDefault();
    command();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => run(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
}
