"use client";

import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { FileText, Upload, X } from "lucide-react";
import { cn } from "cn";
import { Button, buttonVariants } from "@/components/ui/button";
import { TEXT_LINK } from "@/lib/constants";
import { IMPORT_FILE_NOTE, IMPORT_FILE_TYPES } from "@/lib/import-guides";
import { ErrorText } from "@/components/ui/error-text";

/** What the deck and collection apps export. Anything else is almost certainly a mistake worth naming. */
const ACCEPT = [...IMPORT_FILE_TYPES, "text/csv", "text/tab-separated-values", "text/plain"].join(",");

/** Generous for a collection — a 50,000-row CSV is about 8 MB — and small enough to refuse a video by accident. */
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;

/**
 * The paste box on the deck and collection forms. It grows with its text up to about a phone screen's third and then
 * scrolls inside, so a long paste never pushes the button that submits it off the page.
 */
export const IMPORT_TEXT_BOX = "max-h-72 overflow-y-auto text-base sm:text-sm";

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(0)} MB`;

/**
 * Takes a collection or deck export as a file, by drop or by picker.
 *
 * Pasting a 50,000-row CSV is not something anyone will do, so a file is the real path for a real collection. The
 * file is read in the browser, which is why the error for an unreadable one has to be specific rather than
 * "something went wrong" — nothing has left the machine yet to blame. Where the contents go next is the caller's
 * business.
 */
export function FileDrop({
  onFile,
  maxBytes = DEFAULT_MAX_BYTES,
  disabled = false,
  compact = false,
}: {
  /**
   * Called with the file's text and its name, once it has been read. A returned string is the file's problem, shown
   * under the control, for a file that reads fine but can't be used (too long for the box it is meant for).
   */
  onFile: (text: string, fileName: string) => string | undefined;
  /** Largest file taken; the deck tool's is far smaller than a collection's. */
  maxBytes?: number;
  disabled?: boolean;
  /** An outline button in place of the dashed box, to stand beside a form's submit. Takes a drop all the same. */
  compact?: boolean;
}) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function take(file: File | undefined) {
    if (!file || disabled) return;
    setProblem(null);
    if (file.size > maxBytes) {
      setProblem(`File too large (${mb(maxBytes)} max).`);
      return;
    }
    try {
      const text = await file.text();
      if (text.trim() === "") {
        setProblem(`${file.name} is empty.`);
        return;
      }
      const refused = onFile(text, file.name);
      if (refused) setProblem(refused);
    } catch {
      setProblem(`Couldn't read ${file.name}. If it's open in another program, close it and try again.`);
    }
  }

  /*
   * A file picked before the page was interactive sent its change event while React was still hydrating, which drops
   * it: the input holds the file and nothing happened. Take it once hydrated. Later picks go through onChange.
   */
  useEffect(() => {
    const input = inputRef.current;
    const early = input?.files?.[0];
    if (!input || !early) return;
    input.value = "";
    void take(early);
    // Once, on mount: take reads only the props of the moment, and later files arrive through onChange.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const drop = {
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      if (!disabled) setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setOver(false);
      void take(e.dataTransfer.files[0]);
    },
  };
  const input = (
    <input
      ref={inputRef}
      id={inputId}
      type="file"
      aria-label="Choose a file"
      accept={ACCEPT}
      disabled={disabled}
      className="sr-only"
      onChange={(e) => {
        void take(e.target.files?.[0]);
        // Let the same file be chosen again after a failed import.
        e.target.value = "";
      }}
    />
  );

  if (compact) {
    return (
      <div className="flex flex-col gap-2">
        <label
          htmlFor={inputId}
          {...drop}
          className={cn(
            buttonVariants({ variant: "outline", size: "lg" }),
            "w-full has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary",
            over && "border-primary bg-primary/10",
            disabled ? "pointer-events-none opacity-50" : "cursor-pointer",
          )}
        >
          <Upload aria-hidden />
          Choose a file
          {input}
        </label>
        {problem && <ErrorText>{problem}</ErrorText>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {/* The whole box is the file input's label: a press anywhere in it opens the picker. */}
      <label
        htmlFor={inputId}
        {...drop}
        className={cn(
          // Phones don't drag files: there it is a compact row with the picker.
          "block rounded-lg border border-dashed p-6 text-center transition-colors max-sm:p-3",
          "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary",
          // Espresso at rest like an outline button: the whole box takes a file.
          over ? "border-primary bg-primary/5" : "border-primary/55",
          disabled ? "opacity-60" : "cursor-pointer hover:border-primary hover:bg-primary/5",
        )}
      >
        <Upload aria-hidden className="mx-auto size-5 text-muted-foreground max-sm:hidden" />
        <p className="mt-2 text-sm max-sm:mt-0">
          <span className={cn(TEXT_LINK, "font-semibold")}>Choose a file</span>{" "}
          <span className="text-muted-foreground max-sm:hidden">or drag one here</span>
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{IMPORT_FILE_NOTE}</p>
        {input}
      </label>
      {problem && <ErrorText>{problem}</ErrorText>}
    </div>
  );
}

/** Counts a file's lines for the chip, ignoring blank ones, so "300 lines" means 300 entries to the player. */
export function lineCount(text: string): number {
  return text.split("\n").filter((line) => line.trim() !== "").length;
}

/**
 * Stands in for the drop zone and the text box once a file has been read. A 300-row export shown in full pushes the
 * button that imports it thousands of pixels down; a file isn't something anyone reads line by line before using, so
 * the name and a count are enough, with the text a tap away for anyone who wants to check it.
 */
export function LoadedFile({
  name,
  lines,
  textShown,
  onToggleText,
  onRemove,
  tooLargeToShow = false,
  disabled = false,
}: {
  name: string;
  lines: number;
  textShown: boolean;
  /** The text is longer than the box can hold, so it can't be shown in it. */
  tooLargeToShow?: boolean;
  onToggleText: () => void;
  onRemove: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-input bg-sleeve py-2 pr-2 pl-4">
      <FileText aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{name}</p>
        <p className="text-xs text-muted-foreground font-mono">
          {lines.toLocaleString()} line{lines === 1 ? "" : "s"}
        </p>
      </div>
      {tooLargeToShow ? (
        <p className="text-sm text-muted-foreground">Too large to show.</p>
      ) : (
        <Button type="button" size="sm" variant="ghost" aria-expanded={textShown} onClick={onToggleText}>
          {textShown ? "Hide text" : "Show text"}
        </Button>
      )}
      <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${name}`} disabled={disabled} onClick={onRemove}>
        <X aria-hidden />
      </Button>
    </div>
  );
}
