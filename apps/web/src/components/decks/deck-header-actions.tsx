"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { SEAL_BUTTON } from "@/lib/constants";
import { useSavedDeckOwnership } from "./saved-deck-ownership";
import { UploadCollectionPill } from "./upload-collection-pill";

/**
 * The saved deck header's buttons: `children` is Edit and Upgrade (the owner's) or Edit that copies (anyone else's).
 * When the viewer's collection holds every card, Assemble leads them as the page's seal (owner, 2026-12-03): first in
 * the row on a phone, from `lg` a stack with the seal on top and the others side by side under it, each half its
 * width (a lone Edit keeps its half, so it never reads as a second seal). Otherwise Upload collection closes the row
 * for a viewer without a collection.
 */
export function DeckHeaderActions({ assembleHref, children }: { assembleHref: Route; children: ReactNode }) {
  const { complete } = useSavedDeckOwnership();
  if (!complete) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <UploadCollectionPill className="ml-auto" />
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 lg:w-72 lg:flex-col lg:items-stretch">
      <Link href={assembleHref} className={SEAL_BUTTON}>
        Assemble
      </Link>
      <div className="flex flex-wrap items-center gap-2 lg:grid lg:grid-cols-2">{children}</div>
    </div>
  );
}
