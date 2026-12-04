"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { cn } from "cn";
import { SEAL_BUTTON } from "@/lib/constants";
import { useSavedDeckOwnership } from "./saved-deck-ownership";
import { UploadCollectionPill } from "./upload-collection-pill";

/**
 * The saved deck header's buttons: `children` is Edit and Upgrade (the owner's) or Copy (anyone else's). When the
 * viewer's collection holds every card, Assemble joins them as the page's seal (owner, 2026-12-03): on a phone at the
 * row's right end, from `lg` a stack with the seal on top and the others side by side under it, each half its width (Copy alone
 * keeps its half, so it never reads as a second seal).
 * Otherwise the Upload collection pill closes the row for a viewer without a collection.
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
      <div className="flex flex-wrap items-center gap-2 lg:grid lg:grid-cols-2">{children}</div>
      <Link href={assembleHref} className={cn(SEAL_BUTTON, "ml-auto lg:order-first lg:ml-0")}>
        Assemble
      </Link>
    </div>
  );
}
