"use client";

import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { isChunkLoadError } from "@mtg/core/errors";
import { chunkReloadsTried, plannedChunkReload, startChunkReload } from "@/lib/chunk-reload";
import { reportClientError } from "@/lib/client-error-report";
import { SEAL_BUTTON, SEAL_OUTLINE_BUTTON, PAGE_TITLE } from "@/lib/constants";
import { Sheet } from "@/components/ui/sheet";

/**
 * What app/error.tsx and app/global-error.tsx show: a render error, then Try again or Home.
 *
 * Every one is an error ticket. A server error (it has a digest) was ticketed where it happened, by
 * `instrumentation.ts`; a client component's is only seen here, so this sends it. The digest is shown as the error id,
 * so a player's report or screenshot finds its ticket.
 *
 * A script chunk that failed to load reloads the page instead, up to MAX_CHUNK_RELOADS times (`lib/chunk-reload.ts`);
 * the panel and the ticket come only once those are used up.
 */
export function ErrorPanel({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  // Decided on the first render, so a page about to reload never shows the panel.
  const [reload] = useState(() => (error.digest ? null : plannedChunkReload(error)));

  useEffect(() => {
    if (reload) {
      startChunkReload(reload);
      return;
    }
    console.error(error);
    if (!error.digest) {
      reportClientError("boundary.render", error, isChunkLoadError(error) ? { context: { reloadsTried: chunkReloadsTried() } } : {});
    }
  }, [error, reload]);

  if (reload) return null;

  return (
    <Sheet aria-labelledby="error-heading" className="flex flex-col gap-4 max-w-prose">
      <h1 id="error-heading" className={`${PAGE_TITLE} flex items-center gap-2`}>
        <TriangleAlert aria-hidden className="size-6 shrink-0 text-warning" />
        Something broke
      </h1>
      {error.digest && (
        <p className="text-sm text-muted-foreground">
          Error id <span className="font-mono">{error.digest}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={SEAL_BUTTON} onClick={() => retry()}>
          Try again
        </button>
        <Link href="/" className={SEAL_OUTLINE_BUTTON}>
          Home
        </Link>
      </div>
    </Sheet>
  );
}
