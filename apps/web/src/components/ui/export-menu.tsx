"use client";

import { CircleCheck, CircleAlert, ClipboardCopy, Download, ExternalLink, X } from "lucide-react";
import type { ExportTarget } from "@mtg/core/parse";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Toast } from "@/components/ui/toast";
import { TEXT_LINK } from "@/lib/constants";

/** A menu row's height on phones: a full touch target. */
export const MENU_ROW = "max-sm:min-h-11";

/** Long enough to read what to do on the other site and reach its link. */
const SITE_NOTICE_MS = 20_000;
/** Long enough to read one word. */
const FILE_NOTICE_MS = 4_000;

/** The part of a destination the menu and its notice read: every one but the rows it formats. */
type MenuTarget = Omit<ExportTarget<string, never>, "format">;

/** What became of an export, and where to take it. */
export interface ExportNotice {
  message: string;
  /** What to know before importing it there. */
  note?: string;
  link?: { href: string; label: string };
  failed?: boolean;
}

/** How long a notice stays when it isn't dismissed. */
export const exportNoticeMs = (notice: ExportNotice): number => (notice.link ? SITE_NOTICE_MS : FILE_NOTICE_MS);

/** What to say once a list is on the clipboard or in a file. `unplaced`: cards the site may not place, having no set. */
export function exportNotice(target: MenuTarget, done: "copied" | "downloaded" | "copyFailed", unplaced = 0): ExportNotice {
  const { label, importUrl, importIsGuide, importAs, needsPrinting } = target;
  if (!importUrl) return { message: "Downloaded" };
  const notes = [
    ...(importAs ? [`Import it there as ${importAs}.`] : []),
    ...(needsPrinting && unplaced > 0
      ? [
          unplaced === 1
            ? `1 card has no set, so ${label} may skip it or ask about it.`
            : `${unplaced.toLocaleString("en-US")} cards have no set, so ${label} may skip them or ask about them.`,
        ]
      : []),
  ];
  return {
    message:
      done === "copied"
        ? `Copied for ${label}`
        : done === "downloaded"
          ? `Downloaded for ${label}`
          : `Couldn't copy, so it downloaded for ${label}`,
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
    link: { href: importUrl, label: `Open ${label}${importIsGuide ? " guide" : ""}` },
  };
}

/**
 * The destinations of an export, as rows of a `DropdownMenu`: the sites, each in its own format, then the files for
 * anywhere else. One list for decks and collections, built from the tables in `@mtg/core/parse`. The word at the end of a
 * row says whether it copies or downloads.
 */
export function ExportMenuItems<T extends MenuTarget>({ targets, onPick }: { targets: readonly T[]; onPick: (target: T) => void }) {
  const rows = (group: readonly T[]) =>
    group.map((target) => {
      const Icon = target.delivery === "copy" ? ClipboardCopy : Download;
      return (
        <DropdownMenuItem key={target.id} className={MENU_ROW} onSelect={() => onPick(target)}>
          <Icon aria-hidden />
          {target.label}
          <span className="ml-auto pl-4 text-xs text-muted-foreground">{target.delivery === "copy" ? "Copy" : "File"}</span>
        </DropdownMenuItem>
      );
    });
  return (
    <>
      <DropdownMenuGroup aria-label="Export to a site">
        <DropdownMenuLabel>Export to</DropdownMenuLabel>
        {rows(targets.filter((target) => target.importUrl))}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuGroup aria-label="Export a file">{rows(targets.filter((target) => !target.importUrl))}</DropdownMenuGroup>
    </>
  );
}

/** The toast after a choice: what happened, what to know there, and a link to the site (never opened by itself). */
export function ExportNoticeToast({ notice, onDismiss }: { notice: ExportNotice; onDismiss: () => void }) {
  const { message, note, link, failed = false } = notice;
  return (
    <Toast
      error={failed}
      icon={
        failed ? (
          <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
        ) : (
          <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
        )
      }
      action={
        <Button type="button" variant="ghost" size="icon-lg" aria-label="Dismiss" onClick={onDismiss} className="-my-1 shrink-0">
          <X aria-hidden />
        </Button>
      }
    >
      <span className="flex flex-wrap items-center gap-x-3">
        <span>{message}</span>
        {note && <span className="basis-full text-muted-foreground">{note}</span>}
        {link && (
          <a
            href={link.href}
            target="_blank"
            rel="noreferrer"
            className={cn(TEXT_LINK, "inline-flex items-center gap-1.5 font-semibold max-sm:min-h-11")}
          >
            {link.label}
            <ExternalLink aria-hidden className="size-3.5" />
          </a>
        )}
      </span>
    </Toast>
  );
}
