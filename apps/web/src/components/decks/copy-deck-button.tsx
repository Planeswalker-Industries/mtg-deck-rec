"use client";

import { useEffect, useRef, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DeckId } from "@mtg/core/contract";
import { cn } from "cn";
import { Button, buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { getApis } from "@/lib/api/client";
import { DECK_EDIT_PARAM, DECK_EDIT_VALUE } from "@/lib/constants";

/** The owner's Edit look, so Edit reads the same to everyone. */
const EDIT_BUTTON = cn(buttonVariants({ size: "sm" }), "lit");

/**
 * Edit on a deck the viewer doesn't own (T110): it copies the deck into their decks and opens the copy's editor, so
 * the original stays as its owner left it. Signed out, it signs in first and comes back with `?edit=1`, which copies
 * once and drops the param.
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
  const resuming = resumeEdit && signedIn;
  const [copying, setCopying] = useState(resuming);
  const [error, setError] = useState<string | null>(null);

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

  // Back from sign-in with ?edit=1: copy once when signed in, and clear the param either way.
  const resumed = useRef(false);
  useEffect(() => {
    if (!resumeEdit || resumed.current) return;
    resumed.current = true;
    router.replace(deckPath as Route, { scroll: false });
    if (resuming) void startCopy();
    // startCopy reads only props and state setters; the ref keeps this to one run per return from sign-in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeEdit, resuming, deckPath, router]);

  return (
    <>
      {signedIn ? (
        <Button type="button" size="sm" className="lit" disabled={copying} onClick={copy}>
          {copying ? "Copying…" : "Edit"}
        </Button>
      ) : (
        <Link href={`/sign-in?next=${encodeURIComponent(`${deckPath}?${DECK_EDIT_PARAM}=${DECK_EDIT_VALUE}`)}` as Route} className={EDIT_BUTTON}>
          Edit
        </Link>
      )}
      {/* Its own line under the row, after the pill. */}
      {error && <ErrorText className="order-last basis-full">{error}</ErrorText>}
    </>
  );
}
