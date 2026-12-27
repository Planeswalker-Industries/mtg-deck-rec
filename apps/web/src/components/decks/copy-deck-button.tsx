"use client";

import { useEffect, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DeckId } from "@mtg/core/contract";
import { ErrorText } from "@/components/ui/error-text";
import { getApis } from "@/lib/api/client";
import { DECK_EDIT_PARAM, DECK_EDIT_VALUE } from "@/lib/constants";
import { stashPendingCopy, takePendingCopy } from "@/lib/pending-copy";
import { useResetWhenHidden } from "@/lib/use-reset-when-hidden";
import { useSignInReturn } from "@/lib/use-sign-in-return";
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

  /** Resolves to why the deck couldn't be copied, or null. */
  async function copy(): Promise<string | null> {
    setError(null);
    setCopying(true);
    const result = await getApis().actions.copyDeck({ deckId });
    if (result.ok) {
      // Success keeps "Copying…" until the editor opens.
      router.push(`/decks/${result.data.commanderSlug}/${result.data.code}/edit` as Route);
      return null;
    }
    setError(result.error.message);
    setCopying(false);
    return result.error.message;
  }

  // Back from sign-in with ?edit=1: clear the param, and copy once when signed in and this browser pressed Edit.
  useEffect(() => {
    if (resumeEdit) router.replace(deckPath as Route, { scroll: false });
  }, [resumeEdit, deckPath, router]);
  useSignInReturn({
    asked: resumeEdit,
    signedIn,
    take: () => (takePendingCopy(deckId, "edit") ? "edit" : null),
    run: copy,
  });

  return (
    <>
      {/* The owner's Edit look, so Edit reads the same to everyone. */}
      {signedIn ? (
        <button type="button" className={HEADER_SECONDARY} disabled={copying} onClick={() => void copy()}>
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
  useSignInReturn({
    asked: true,
    // An owner is signed in.
    signedIn: true,
    take: () => (takePendingCopy(deckId, "edit") ? `${deckPath}/edit` : deckPath),
    run: async (path) => {
      router.replace(path as Route, { scroll: false });
      return null;
    },
  });
  return null;
}
