"use client";

import { useEffect, useState } from "react";
import { Check, ChevronDown, ClipboardCopy, FileOutput } from "lucide-react";
import { DECK_EXPORT_TARGETS, decklistText, type DeckExportEntry } from "@mtg/core/parse";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ExportMenuItems, exportNotice, exportNoticeMs, ExportNoticeToast, type ExportNotice } from "@/components/ui/export-menu";
import { ToastRegion } from "@/components/ui/toast";
import { deckFileName, downloadText, downloadUrl } from "@/lib/deck-download";
import { deckExportHref } from "@/lib/deck-export";
import { EXPORT_CONTENT_TYPE } from "@/lib/export-content-type";
import { LABELLED_ICON } from "@/lib/constants";

/** How long "Copied" stays on the button before it reads "Copy" again. */
const COPIED_NOTICE_MS = 2000;

type CopyState = "idle" | "copied" | "failed";

const COPY_LABEL: Record<CopyState, string> = {
  idle: "Copy",
  copied: "Copied",
  failed: "Failed",
};

type DeckTarget = (typeof DECK_EXPORT_TARGETS)[number];

/** Copies the plain decklist in one tap, saying "Copied" (or "Failed") for a moment. */
function CopyDecklistButton({ text, disabled }: { text: () => string | null; disabled: boolean }) {
  const [copy, setCopy] = useState<CopyState>("idle");

  useEffect(() => {
    if (copy === "idle") return;
    const timer = setTimeout(() => setCopy("idle"), COPIED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  const copyText = async () => {
    const value = text();
    if (value === null) return setCopy("failed");
    try {
      await navigator.clipboard.writeText(value);
      setCopy("copied");
    } catch {
      // Clipboard access can be refused (an insecure origin, a denied permission); the Export menu's files still work.
      setCopy("failed");
    }
  };

  return (
    <>
      <Button
        variant="ghost"
        className={LABELLED_ICON}
        onClick={copyText}
        disabled={disabled}
        aria-label="Copy decklist"
        title="Copy decklist"
      >
        {copy === "copied" ? <Check aria-hidden /> : <ClipboardCopy aria-hidden />}
        {COPY_LABEL[copy]}
      </Button>
      <span role="status" aria-live="polite" className="sr-only">
        {copy === "copied" ? "Decklist copied to the clipboard" : copy === "failed" ? "Couldn't copy the decklist" : ""}
      </span>
    </>
  );
}

/**
 * Taking a deck away: Copy, one tap for the plain decklist, and Export, the menu of sites and files. For every deck,
 * saved or not.
 *
 * `entries` come with the page, printings included where it has them, so a list is on the clipboard within the tap that
 * asked for it: Safari refuses a write that waited for a request. A copy the browser refuses downloads instead.
 */
export function DeckExport({
  entries,
  text = () => decklistText(entries),
  commanders,
  saved,
  disabled = false,
}: {
  entries: readonly DeckExportEntry[];
  /** The plain list, which Copy and the menu's Text share, when it isn't the entries by name (the round's result). */
  text?: () => string | null;
  /** The commanders' names, for the name of a file built here. */
  commanders: (string | undefined)[];
  /** A saved deck's address: its files come from its export route, which checks who may see it. */
  saved?: { commanderSlug: string; code: string };
  disabled?: boolean;
}) {
  const [notice, setNotice] = useState<ExportNotice | null>(null);

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), exportNoticeMs(notice));
    return () => clearTimeout(timer);
  }, [notice]);

  const download = (target: DeckTarget) => {
    if (saved) return downloadUrl(deckExportHref(saved.commanderSlug, saved.code, target.id));
    const body = target.id === "txt" ? text() : target.format(entries);
    downloadText(body, deckFileName(commanders, target.extension), EXPORT_CONTENT_TYPE[target.extension]);
  };

  const pick = async (target: DeckTarget) => {
    if (target.delivery === "file") {
      download(target);
      return setNotice(exportNotice(target, "downloaded"));
    }
    try {
      await navigator.clipboard.writeText(target.format(entries));
      setNotice(exportNotice(target, "copied"));
    } catch {
      download(target);
      setNotice(exportNotice(target, "copyFailed"));
    }
  };

  return (
    <div className="flex shrink-0 items-center gap-1">
      <CopyDecklistButton text={text} disabled={disabled} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {/* Named as a button again (the trigger renames it), so the deck workspace gives its label the weight of Copy's. */}
          <Button
            data-slot="button"
            type="button"
            variant="ghost"
            className={LABELLED_ICON}
            disabled={disabled}
            aria-label="Export decklist"
          >
            <FileOutput aria-hidden />
            <span className="flex items-center gap-0.5">
              Export
              <ChevronDown aria-hidden className="size-3" />
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-56">
          <ExportMenuItems targets={DECK_EXPORT_TARGETS} onPick={(target) => void pick(target)} />
        </DropdownMenuContent>
      </DropdownMenu>
      <ToastRegion className="bottom-[calc(var(--deck-stats-dock,0px)+1rem)]">
        {notice && <ExportNoticeToast notice={notice} onDismiss={() => setNotice(null)} />}
      </ToastRegion>
    </div>
  );
}
