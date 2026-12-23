"use client";

import { useEffect } from "react";
import { CircleAlert, CircleCheck, LoaderCircle, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { exportNoticeMs, ExportNoticeToast } from "@/components/ui/export-menu";
import { Toast, ToastRegion } from "@/components/ui/toast";
import { REMOVE_UNDO_MS, type EditNotice } from "./use-collection-editor";

/** How long "Saved" stays once every write has landed: long enough to read one word. */
const SAVED_TOAST_MS = 2000;

/**
 * The collection editor's toast: Saving…, Saved, a card just taken out with Undo, or a failed write. Pinned to the
 * bottom of the screen, so it shows wherever in the grid the edit was made; on phones it sits above the floating
 * search button.
 */
export function CollectionToast({ notice, onDismiss }: { notice: EditNotice | null; onDismiss: () => void }) {
  useEffect(() => {
    const shownMs = notice && noticeMs(notice);
    if (shownMs === null) return;
    const timer = window.setTimeout(onDismiss, shownMs);
    return () => window.clearTimeout(timer);
  }, [notice, onDismiss]);

  return <ToastRegion className="bottom-20 sm:bottom-4">{notice && <NoticeToast notice={notice} onDismiss={onDismiss} />}</ToastRegion>;
}

/** Saved, Removed and an export's notice go by themselves; an error stays until dismissed, so it can't be missed. */
function noticeMs(notice: EditNotice): number | null {
  switch (notice.kind) {
    case "saved":
    case "info":
      return SAVED_TOAST_MS;
    case "removed":
      return REMOVE_UNDO_MS;
    case "exported":
      return exportNoticeMs(notice.notice);
    case "saving":
    case "exporting":
    case "error":
      return null;
  }
}

function NoticeToast({ notice, onDismiss }: { notice: EditNotice; onDismiss: () => void }) {
  switch (notice.kind) {
    case "saving":
    case "exporting":
      return (
        <Toast icon={<LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />}>
          {notice.kind === "saving" ? "Saving…" : "Preparing your file…"}
        </Toast>
      );
    case "exported":
      return <ExportNoticeToast notice={notice.notice} onDismiss={onDismiss} />;
    case "saved":
      return <Toast icon={<CircleCheck aria-hidden className="size-4 shrink-0 text-success" />}>Saved</Toast>;
    case "info":
      return <Toast icon={<CircleCheck aria-hidden className="size-4 shrink-0 text-success" />}>{notice.message}</Toast>;
    case "removed":
      return (
        <Toast
          icon={<Trash2 aria-hidden className="size-4 shrink-0 text-cut" />}
          action={
            <Button type="button" variant="ghost" size="lg" onClick={notice.undo} className="-my-1 shrink-0 font-semibold">
              Undo
            </Button>
          }
        >
          <span className="block truncate">Removed {notice.name}</span>
        </Toast>
      );
    case "error":
      return (
        <Toast
          error
          icon={<CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />}
          action={
            <Button type="button" variant="ghost" size="icon-lg" aria-label="Dismiss" onClick={onDismiss} className="-my-1 shrink-0">
              <X aria-hidden />
            </Button>
          }
        >
          {notice.message}
        </Toast>
      );
  }
}
