"use client";

import { useEffect, useEffectEvent } from "react";

/** Where a letter is something being written, not a command. */
const WRITING = "input, textarea, select, [contenteditable], [role=dialog]";

/**
 * Single-key commands for working through a list (J and K to walk it, E to resolve). They sleep while something is being
 * typed, while a dialog is open and with a modifier held, so the browser's own shortcuts keep working.
 */
export function useKeys(commands: Partial<Record<string, (() => void) | undefined>>) {
  const run = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest(WRITING)) return;
    if (document.querySelector("[role=dialog]")) return;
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
