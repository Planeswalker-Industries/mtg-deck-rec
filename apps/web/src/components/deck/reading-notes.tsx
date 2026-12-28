"use client";

import { SHARE_SITE_NAMES } from "@mtg/core/parse";
import { ErrorText } from "@/components/ui/error-text";
import { Sheet } from "@/components/ui/sheet";
import { TEXT_LINK } from "@/lib/constants";
import { useDeckSession } from "./deck-session";
import { PanelError } from "./panel-state";
import { ResolutionIssues } from "./resolution-issues";

/** Before the reason a save after sign-in failed. */
export const SAVE_FAILED = "Couldn't save your deck:";
/** What a page says while it finishes one. */
export const FINISHING_SAVE_COPY = { label: "Saving your deck to your new account…" };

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

/** Why the save a player signed in for failed: the deck is still here, to save again. */
export function SaveFailure() {
  const { saves } = useDeckSession();
  if (saves.returnError === null) return null;
  return (
    <Sheet as="div" padding="compact">
      <ErrorText>
        {SAVE_FAILED} {saves.returnError}
      </ErrorText>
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
