"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { DiscoverResult, OwnershipInput, Result } from "@mtg/core/contract";
import { COLLECTION_UNCHECKED, notifyCollectionChanged, type CollectionSource } from "@/components/collection/use-collection-source";
import { offline } from "@/lib/api/call-action";
import { getApis } from "@/lib/api/client";
import { reportClientError } from "@/lib/client-error-report";
import { ownershipKey, sessionOwnership } from "@/lib/collection-ownership";

/** What Discover shows: a wait, no collection to read, the answer, or why there isn't one. */
export type DiscoverState =
  | { status: "loading" }
  /** The browser's collection is on its way into the account; the read waits, so it is made once, over all of it. */
  | { status: "moving" }
  | { status: "none"; signedIn: boolean }
  | { status: "error"; message: string }
  /** `key` names the collection the answer is about, so what is drawn from it starts over with a new one. */
  | { status: "ready"; key: string; result: DiscoverResult; source: CollectionSource };

const READ_FAILED = "Couldn't look through your collection. Try again in a moment.";

/** A browser collection about to move, or moving, into the account. A failed move leaves it where it is. */
function isMoving(source: CollectionSource): boolean {
  if (source.kind === "browser") return source.signedIn && !source.moveFailed && source.collection.rows.length > 0;
  return source.kind === "account" && source.pending !== undefined && !source.pending.failed && source.pending.totals.totalQuantity > 0;
}

/** The collection as the request names it; null while there is none to read. */
function ownershipOf(source: CollectionSource): OwnershipInput | null {
  if (source.kind === "browser") return sessionOwnership(source.collection);
  return source.kind === "account" ? { kind: "account" } : null;
}

/** The request never says what an account holds, so its last change and size stand for it. */
function collectionVersion(source: CollectionSource): string {
  if (source.kind !== "account") return "";
  const { updatedAt, uniqueCards, totalQuantity } = source.totals;
  return `:${updatedAt}:${uniqueCards}:${totalQuantity}`;
}

/**
 * The commanders the visitor's collection suits (`recs.discover`). Read once the collection is known, again whenever it
 * changes, and not while it stays the same. An answer is only ever shown for the collection it was read from, and one
 * that arrives after a newer read started is dropped. `refreshing`: the collection is being checked again.
 */
export function useDiscover(source: CollectionSource, refreshing: boolean): { state: DiscoverState; retry: () => void } {
  const ownership = useMemo(() => ownershipOf(source), [source]);
  const moving = isMoving(source);
  const collection = useMemo(
    () => (ownership && !moving ? `${ownershipKey(ownership)}${collectionVersion(source)}` : null),
    [ownership, moving, source],
  );
  const [attempt, setAttempt] = useState(0);
  const wanted = collection === null ? null : `${attempt}:${collection}`;
  const [answer, setAnswer] = useState<{ key: string; result: Result<DiscoverResult> } | null>(null);
  /** The collection last asked about, so a re-render or a re-shown page doesn't ask again. */
  const asked = useRef<string | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (wanted === null || ownership === null || asked.current === wanted) return;
    asked.current = wanted;
    const id = ++latest.current;
    const context = { ownershipKind: ownership.kind };
    void getApis()
      .recs.discover({ ownership })
      .catch((error: unknown): Result<DiscoverResult> => {
        reportClientError("discover.read", error, { context });
        return { ok: false, error: { code: "UPSTREAM_UNAVAILABLE", message: READ_FAILED } };
      })
      .then((result) => {
        if (id !== latest.current) return;
        // The server files its own failures; only the browser sees that it couldn't be reached.
        if (!result.ok && result.error === offline) {
          reportClientError("discover.read", new Error(result.error.message), { code: result.error.code, context });
        }
        setAnswer({ key: wanted, result });
      });
  }, [wanted, ownership]);

  const retry = () => setAttempt((n) => n + 1);
  if (source.kind === "none" && source.checkFailed) {
    return {
      state: refreshing ? { status: "loading" } : { status: "error", message: COLLECTION_UNCHECKED },
      retry: notifyCollectionChanged,
    };
  }
  if (source.kind === "none") return { state: { status: "none", signedIn: source.signedIn }, retry };
  if (moving) return { state: { status: "moving" }, retry };
  if (wanted === null || answer === null || answer.key !== wanted) return { state: { status: "loading" }, retry };
  return answer.result.ok
    ? { state: { status: "ready", key: answer.key, result: answer.result.data, source }, retry }
    : { state: { status: "error", message: answer.result.error.message }, retry };
}
