"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";
import { useCollectionSource } from "@/components/collection/use-collection-source";
import { PHONE_HIT_AREA, PILL_OFF } from "@/lib/constants";

/**
 * The saved deck page's way to a collection (T110): a narrow pill at the title card's bottom right, for a viewer with
 * no collection yet, signed in or out. Hidden while the collection loads, so it never flashes for one who has it.
 * The import comes back to this deck.
 */
export function UploadCollectionPill({ className }: { className?: string }) {
  const { source } = useCollectionSource();
  const pathname = usePathname();
  if (source.kind !== "none") return null;
  return (
    <Link
      href={`/collection/import?next=${encodeURIComponent(pathname)}` as Route}
      className={cn(
        "rounded-full border px-3 py-1 text-sm font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
        PILL_OFF,
        PHONE_HIT_AREA,
        className,
      )}
    >
      Upload collection
    </Link>
  );
}
