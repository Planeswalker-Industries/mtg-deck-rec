"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { cn } from "cn";
import { SEAL_BUTTON } from "@/lib/constants";
import { useSavedDeckOwnership } from "./saved-deck-ownership";

/**
 * The saved deck header's buttons: `children` is Edit and Upgrade (the owner's) or Edit that copies (anyone else's).
 * When the viewer's collection holds every card, Assemble leads them as the page's seal (owner, 2026-12-03): first in
 * the row on a phone, from `lg` a stack with the seal on top and the others side by side under it, each half its
 * width (a lone Edit keeps its half, so it never reads as a second seal). `inRow`: on a sheet of its own (the page a
 * save lands on) they stay in one row at every width.
 */
export function DeckHeaderActions({
  assembleHref,
  inRow = false,
  inBook = false,
  children,
}: {
  assembleHref: Route;
  inRow?: boolean;
  /** On the book's left page: the seal its full width, the others half each under it. */
  inBook?: boolean;
  children: ReactNode;
}) {
  const { complete } = useSavedDeckOwnership();
  if (inBook) {
    return (
      <div className="flex flex-col gap-3 *:w-full">
        {complete && (
          <Link href={assembleHref} className={SEAL_BUTTON}>
            Assemble
          </Link>
        )}
        <div className="grid grid-cols-2 gap-3">{children}</div>
      </div>
    );
  }
  if (!complete) {
    return <div className="flex flex-wrap items-center gap-2">{children}</div>;
  }
  return (
    <div className={cn("flex flex-wrap items-center gap-2", !inRow && "lg:w-72 lg:flex-col lg:items-stretch")}>
      <Link href={assembleHref} className={SEAL_BUTTON}>
        Assemble
      </Link>
      <div className={cn("flex flex-wrap items-center gap-2", !inRow && "lg:grid lg:grid-cols-2")}>{children}</div>
    </div>
  );
}
