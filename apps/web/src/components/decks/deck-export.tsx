"use client";

import { useEffect, useState } from "react";
import { Check, ChevronDown, ClipboardCopy, Download } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { deckFileName, downloadText } from "@/lib/deck-download";
import { deckExportHref } from "@/lib/deck-export";
import { LABELLED_ICON } from "@/lib/constants";

/** How long "Copied" stays on the button before it reads "Copy decklist" again. */
const COPIED_NOTICE_MS = 2000;

type CopyState = "idle" | "copied" | "failed";

const COPY_LABEL: Record<CopyState, string> = {
  idle: "Copy decklist",
  copied: "Copied",
  failed: "Copy failed",
};

/** The short labels beside the clipboard icon, where the button sits among others. */
const SHORT_COPY_LABEL: Record<CopyState, string> = {
  idle: "Copy",
  copied: "Copied",
  failed: "Failed",
};

/**
 * Copies a decklist to the clipboard, saying "Copied" (or "Copy failed") for a moment. Shared by a saved deck's export
 * and the deck tool's Done step.
 */
export function CopyDecklistButton({
  text,
  size = "sm",
  disabled = false,
  short = false,
  iconOnly = false,
}: {
  /** The decklist, or a function that builds it at the moment of copying. */
  text: string | (() => string | null);
  size?: "sm" | "lg";
  disabled?: boolean;
  /** A clipboard icon and "Copy", for a row of buttons. */
  short?: boolean;
  /** For a toolbar: the clipboard icon (a check while "copied") over its word, as every icon action (`LABELLED_ICON`). */
  iconOnly?: boolean;
}) {
  const [copy, setCopy] = useState<CopyState>("idle");

  useEffect(() => {
    if (copy === "idle") return;
    const timer = setTimeout(() => setCopy("idle"), COPIED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  const copyText = async () => {
    const value = typeof text === "function" ? text() : text;
    if (value === null) return setCopy("failed");
    try {
      await navigator.clipboard.writeText(value);
      setCopy("copied");
    } catch {
      // Clipboard access can be refused (an insecure origin, a denied permission); the downloads still work.
      setCopy("failed");
    }
  };

  return (
    <>
      {iconOnly ? (
        <Button
          variant="ghost"
          className={LABELLED_ICON}
          onClick={copyText}
          disabled={disabled}
          aria-label="Copy decklist"
          title="Copy decklist"
        >
          {copy === "copied" ? <Check aria-hidden /> : <ClipboardCopy aria-hidden />}
          {SHORT_COPY_LABEL[copy]}
        </Button>
      ) : (
        <Button variant="outline" size={size} onClick={copyText} disabled={disabled} {...(short ? { "aria-label": "Copy decklist" } : {})}>
          {short && <ClipboardCopy aria-hidden />}
          {(short ? SHORT_COPY_LABEL : COPY_LABEL)[copy]}
        </Button>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {copy === "copied" ? "Decklist copied to the clipboard" : copy === "failed" ? "Couldn't copy the decklist" : ""}
      </span>
    </>
  );
}

const CSV_TYPE = "text/csv;charset=utf-8";

/**
 * Copy beside a Download menu of the text file and the CSV, each a link (`href`) or built in the browser (`onSelect`).
 * `iconOnly` sets each word under its icon, for a toolbar row.
 */
function ExportRow({
  text,
  txt,
  csv,
  iconOnly = false,
}: {
  text: string;
  txt: { href: string } | { onSelect: () => void };
  csv: { href: string } | { onSelect: () => void };
  iconOnly?: boolean;
}) {
  const item = (format: { href: string } | { onSelect: () => void }, label: string) =>
    "href" in format ? (
      <DropdownMenuItem asChild className="text-primary focus:text-primary">
        <a href={format.href} download>
          {label}
        </a>
      </DropdownMenuItem>
    ) : (
      <DropdownMenuItem className="text-primary focus:text-primary" onSelect={format.onSelect}>
        {label}
      </DropdownMenuItem>
    );
  return (
    <div className={cn("flex flex-wrap items-center", iconOnly ? "gap-1" : "gap-2")}>
      <CopyDecklistButton text={text} short iconOnly={iconOnly} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {iconOnly ? (
            <Button type="button" variant="ghost" className={LABELLED_ICON} aria-label="Download decklist">
              <Download aria-hidden />
              <span className="flex items-center gap-0.5">
                Download
                <ChevronDown aria-hidden className="size-3" />
              </span>
            </Button>
          ) : (
            <Button type="button" variant="outline" size="sm">
              <Download aria-hidden />
              Download
              <ChevronDown aria-hidden />
            </Button>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {item(txt, "Text (.txt)")}
          {item(csv, "CSV (.csv)")}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * Copy the deck as text, or download it as a text file or a CSV.
 *
 * The copied text is the same decklist the text download holds, built on the server beside the page, so copying
 * needs no request. Downloads go to the export route, which checks visibility the same way the page does.
 */
export function DeckExport({
  text,
  commanderSlug,
  code,
  iconOnly = false,
}: {
  text: string;
  commanderSlug: string;
  code: string;
  iconOnly?: boolean;
}) {
  return (
    <ExportRow
      iconOnly={iconOnly}
      text={text}
      txt={{ href: deckExportHref(commanderSlug, code, "txt") }}
      csv={{ href: deckExportHref(commanderSlug, code, "csv") }}
    />
  );
}

/** The same Copy and Download for a deck that isn't saved: it has no export route, so the files are built here. */
export function UnsavedDeckExport({
  text,
  csv,
  commanders,
  iconOnly = false,
}: {
  text: string;
  csv: string;
  commanders: string[];
  iconOnly?: boolean;
}) {
  return (
    <ExportRow
      iconOnly={iconOnly}
      text={text}
      txt={{ onSelect: () => downloadText(text, deckFileName(commanders)) }}
      csv={{ onSelect: () => downloadText(csv, deckFileName(commanders, "csv"), CSV_TYPE) }}
    />
  );
}
