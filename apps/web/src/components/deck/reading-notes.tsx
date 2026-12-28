"use client";

import { SHARE_SITE_NAMES } from "@mtg/core/parse";
import { Sheet } from "@/components/ui/sheet";
import { TEXT_LINK } from "@/lib/constants";
import { useDeckSession } from "./deck-session";
import { PanelError } from "./panel-state";
import { ResolutionIssues } from "./resolution-issues";

/** Where the decklist came from. */
export function ImportedFrom() {
  const { tool } = useDeckSession();
  if (!tool.importedFrom || tool.reading.status !== "read") return null;
  return (
    <p className="text-sm text-muted-foreground">
      Imported from{" "}
      <a href={tool.importedFrom.url} target="_blank" rel="noreferrer" className={TEXT_LINK}>
        {SHARE_SITE_NAMES[tool.importedFrom.source]}
      </a>
      . Edit the decklist to change it here.
    </p>
  );
}

/** Why the decklist couldn't be read, on a sheet of its own: a bare alert would lie on the walnut. */
export function ReadingFailure() {
  const { tool } = useDeckSession();
  if (tool.reading.status !== "failed") return null;
  return (
    <Sheet as="div" padding="compact">
      <PanelError message={tool.reading.message} />
    </Sheet>
  );
}

/** The lines the deck is read without, and its issues while no deck bar or commander picker (`picking`) says them. */
export function ReadingIssues({ picking = false }: { picking?: boolean }) {
  const { tool } = useDeckSession();
  const { analysis, context } = tool;
  return (
    <ResolutionIssues
      skipped={tool.skippedLines}
      issues={analysis?.issues ?? []}
      hideIssues={analysis !== null && (context !== null || picking)}
    />
  );
}
