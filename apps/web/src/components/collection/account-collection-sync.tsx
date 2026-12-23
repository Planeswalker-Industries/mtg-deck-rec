"use client";

import { useEffect, useRef } from "react";
import { getApis } from "@/lib/api/client";
import { clearCollection, loadCollection } from "@/lib/collection-store";
import { withCollectionWrite } from "@/lib/collection-lock";
import { notifyCollectionChanged, setBrowserMoveFailed } from "./use-collection-source";
import { reportClientError } from "@/lib/client-error-report";
import { MAX_COLLECTION_ROWS_PER_CALL } from "@mtg/core/schemas";

async function moveToAccount() {
  // Read inside the lock: a replacement committed in another tab first has already removed the browser copy.
  const local = await loadCollection();
  if (!local || local.rows.length === 0) {
    // Another tab moved it: this page may still be waiting for the move it saw coming.
    notifyCollectionChanged();
    return;
  }

  let importId: string | null = null;
  for (let start = 0; start < local.rows.length; start += MAX_COLLECTION_ROWS_PER_CALL) {
    const result = await getApis().actions.saveCollectionBatch({
      importId,
      sourceApp: "text",
      mode: "merge",
      rows: local.rows.slice(start, start + MAX_COLLECTION_ROWS_PER_CALL),
      final: start + MAX_COLLECTION_ROWS_PER_CALL >= local.rows.length,
    });
    if (!result.ok) {
      setBrowserMoveFailed(true);
      return;
    }
    importId = result.data.importId;
  }
  await clearCollection();
  setBrowserMoveFailed(false);
}

/**
 * Mounted for signed-in visitors. A collection imported in this browser before signing in moves to the account right
 * away (merged with anything already saved there), and the browser copy is removed. The account only changes when the
 * whole upload commits, so a failed attempt leaves both copies as they were and the next page load tries again. The
 * collection write lock (`withCollectionWrite`) queues the move behind any import in another tab, and a second tab's
 * move finds the browser copy already gone.
 */
export function AccountCollectionSync() {
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void withCollectionWrite(moveToAccount).catch((err: unknown) => {
      reportClientError("collection.moveToAccount", err);
      setBrowserMoveFailed(true);
    });
  }, []);

  return null;
}
