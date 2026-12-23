"use client";

import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { CollectionTokenEntry, TokenPrintingId } from "@mtg/core/contract";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import { reportClientError } from "@/lib/client-error-report";
import { removeCollectionToken } from "@/lib/collection-store";
import { REMOVE_UNDO_MS, type EditNotice } from "./use-collection-editor";
import { useWriteOnLeave } from "./use-write-on-leave";

interface Removal {
  id: TokenPrintingId;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Taking tokens out of the collection on screen, as `useCollectionEditor` takes out a card: the tile fades at once and
 * stays until editing is done, the toast offers Undo for a few seconds, and only then is it written. One removal waits at
 * a time: the next one writes the last, whose Undo the new toast has replaced.
 */
export function useTokenEditor(
  loaded: CollectionTokenEntry[],
  where: "browser" | "account",
  setNotice: Dispatch<SetStateAction<EditNotice | null>>,
) {
  const [entries, setEntries] = useState(loaded);
  const [removed, setRemoved] = useState<ReadonlySet<TokenPrintingId>>(new Set());
  /** Removals waiting or being written: a list that loads meanwhile may still hold them. `unsaved` mirrors it for events. */
  const [saving, setSaving] = useState(0);
  const unsaved = useRef(0);
  const waiting = useRef<Removal | null>(null);

  if (loaded !== entries && saving === 0) {
    setEntries(loaded);
    setRemoved(new Set());
  }

  function countSaving(by: 1 | -1) {
    unsaved.current += by;
    setSaving((n) => n + by);
  }

  const putBack = (id: TokenPrintingId) => setRemoved((ids) => new Set([...ids].filter((other) => other !== id)));

  function undo(id: TokenPrintingId) {
    if (waiting.current?.id !== id) return;
    clearTimeout(waiting.current.timer);
    waiting.current = null;
    putBack(id);
    countSaving(-1);
    setNotice(null);
  }

  async function write(id: TokenPrintingId): Promise<string | null> {
    try {
      if (where === "account") {
        const result = await getApis().actions.removeCollectionToken({ tokenPrintingId: id });
        return result.ok ? null : result.error.message;
      }
      await removeCollectionToken(id);
      return null;
    } catch (err) {
      reportClientError("collection.removeToken", err);
      return err instanceof Error && err.message ? err.message : "Couldn't remove that token. Try again in a moment.";
    }
  }

  /** Writes the removal still waiting for its Undo now. */
  async function flush() {
    const removal = waiting.current;
    if (!removal) return;
    waiting.current = null;
    clearTimeout(removal.timer);
    setNotice((current) => (current?.kind === "removed" && current.id === removal.id ? { kind: "saving" } : current));
    const problem = await write(removal.id);
    if (problem) {
      putBack(removal.id);
      setNotice({ kind: "error", message: problem });
    } else setNotice((current) => (current?.kind === "saving" ? { kind: "saved" } : current));
    countSaving(-1);
  }

  function remove({ token }: CollectionTokenEntry) {
    void flush();
    setRemoved((ids) => new Set([...ids, token.id]));
    countSaving(1);
    waiting.current = { id: token.id, timer: setTimeout(() => void flush(), REMOVE_UNDO_MS) };
    setNotice({ kind: "removed", id: token.id, name: displayName(token), undo: () => undo(token.id) });
  }

  useWriteOnLeave(
    () => void flush(),
    () => unsaved.current > 0,
  );

  return {
    /** Every token, those taken out included, for the page while editing. */
    entries,
    removed,
    /** The tokens still in the collection. */
    visible: entries.filter((entry) => !removed.has(entry.token.id)),
    remove,
    flush,
  };
}

export type TokenEditor = ReturnType<typeof useTokenEditor>;
