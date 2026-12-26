"use client";

import { useEffect, useRef, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DeckId } from "@mtg/core/contract";
import { ErrorText } from "@/components/ui/error-text";
import { getApis } from "@/lib/api/client";
import { DECK_EDIT_PARAM, DECK_EDIT_VALUE } from "@/lib/constants";
import { stashPendingCopy, takePendingCopy } from "@/lib/pending-copy";
import { useResetWhenHidden } from "@/lib/use-reset-when-hidden";
import { HEADER_SECONDARY } from "./deck-header-buttons";

/**
 * Edit on a deck the viewer doesn't own (T110): it copies the deck into their decks and opens the copy's editor, so
 * the original stays as its owner left it. Signed out, it signs in first and comes back with `?edit=1`, which drops
 * the param and copies once, only when this browser pressed Edit before signing in.
 */
export function CopyDeckButton({
  deckId,
  deckPath,
  signedIn,
  resumeEdit,
}: {
  deckId: DeckId;
  /** This deck's page, where sign-in returns. */
  deckPath: string;
  signedIn: boolean;
  /** Back from sign-in with `?edit=1`. */
  resumeEdit: boolean;
}) {
  const router = useRouter();
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Back from the copy's editor: this page is shown again as it was left, and Edit must answer again.
  useResetWhenHidden(() => setCopying(false));

  const startCopy = () =>
    getApis()
      .actions.copyDeck({ deckId })
      .then((result) => {
        // Success keeps "Copying…" until the editor opens.
        if (result.ok) router.push(`/decks/${result.data.commanderSlug}/${result.data.code}/edit` as Route);
        else {
          setError(result.error.message);
          setCopying(false);
        }
      });

  function copy() {
    setError(null);
    setCopying(true);
    void startCopy();
  }

  // Back from sign-in with ?edit=1: clear the param, and copy once when signed in and this browser pressed Edit.
  const resumed = useRef(false);
  useEffect(() => {
    if (!resumeEdit || resumed.current) return;
    resumed.current = true;
    router.replace(deckPath as Route, { scroll: false });
    if (!signedIn || !takePendingCopy(deckId, "edit")) return;
    // The request lives in localStorage, readable only after hydration, so the copy starts from here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    copy();
    // copy reads only props and state setters; the ref keeps this to one run per return from sign-in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeEdit, signedIn, deckId, deckPath, router]);

  return (
    <>
      {/* The owner's Edit look, so Edit reads the same to everyone. */}
      {signedIn ? (
        <button type="button" className={HEADER_SECONDARY} disabled={copying} onClick={copy}>
          {copying ? "Copying…" : "Edit"}
        </button>
      ) : (
        <Link
          href={`/sign-in?next=${encodeURIComponent(`${deckPath}?${DECK_EDIT_PARAM}=${DECK_EDIT_VALUE}`)}` as Route}
          className={HEADER_SECONDARY}
          onClick={() => stashPendingCopy(deckId, "edit")}
        >
          Edit
        </Link>
      )}
      {/* Its own line under the row, after the pill. */}
      {error && <ErrorText className="order-last basis-full">{error}</ErrorText>}
    </>
  );
}

/**
 * The owner back from sign-in with `?edit=1` (they pressed Edit on their own deck while signed out): their own editor
 * when this browser pressed Edit, and the param cleared either way.
 */
export function OwnerEditResume({ deckId, deckPath }: { deckId: DeckId; deckPath: string }) {
  const router = useRouter();
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    router.replace((takePendingCopy(deckId, "edit") ? `${deckPath}/edit` : deckPath) as Route, { scroll: false });
  }, [deckId, deckPath, router]);
  return null;
}
