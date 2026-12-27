"use client";

import { useEffect, useRef } from "react";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { DISCOVER_HREF } from "@/lib/constants";
import { safeNextPath } from "@/lib/safe-path";
import { CollectionImport } from "./collection-import";
import { useCollectionSource } from "./use-collection-source";

const SIGN_IN_HREF = "/sign-in?next=/collection/import" as Route;

/** The import page: `CollectionImport`, with where the player goes next read from the address. */
export function CollectionTool({ topdeck, backLabel }: { topdeck: boolean; backLabel?: string | undefined }) {
  const params = useSearchParams();
  const next = params.get("next");
  const nextPath = next === null ? null : (safeNextPath(next, "/upgrade") as Route);
  const fromDiscovery = nextPath === DISCOVER_HREF;
  // `ifEmpty`: the deck tool's "Upload a collection" sends players here after signing in; one whose account already
  // has a collection goes straight back.
  const ifEmpty = params.get("ifEmpty") === "1";
  const router = useRouter();
  const { source, setSource } = useCollectionSource();
  // Decided once, on the collection as the page found it: an import made here stays to show how it went.
  const returnChecked = useRef(false);
  useEffect(() => {
    if (!ifEmpty || returnChecked.current || source.kind === "loading") return;
    returnChecked.current = true;
    if (source.kind === "account") router.replace(safeNextPath(next, "/upgrade") as Route);
  }, [ifEmpty, source.kind, next, router]);
  return (
    <CollectionImport
      heading="Import your collection"
      source={source}
      setSource={setSource}
      signInHref={SIGN_IN_HREF}
      fromDiscovery={fromDiscovery}
      deckHref={fromDiscovery ? null : nextPath}
      backLabel={backLabel}
      topdeck={topdeck}
    />
  );
}
