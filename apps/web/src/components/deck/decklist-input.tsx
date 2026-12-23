"use client";

import { useState, type ReactNode } from "react";
import { decklistFromFile } from "@mtg/core/parse";
import { MAX_DECKLIST_CHARS } from "@mtg/core/schemas";
import { cn } from "cn";
import { FileDrop, IMPORT_TEXT_BOX, LoadedFile, lineCount } from "@/components/collection/file-drop";
import { ImportGuide } from "@/components/collection/import-guide";
import { ErrorText } from "@/components/ui/error-text";
import { TextLimitCount, charLimitError, useTextLimit } from "@/components/ui/text-limit";
import { Textarea } from "@/components/ui/textarea";
import { MAX_DECK_FILE_BYTES } from "@/lib/constants";
import { linkAdvice } from "@/lib/import-guides";

const PLACEHOLDER = `Commander
1 Liesa, Forgotten Archangel

Deck
1 Sol Ring
1 Arcane Signet
…`;

/** Tall enough to show a commander, the deck heading and a few cards of the placeholder before it scrolls. */
const DECKLIST_ROWS = 9;

/**
 * What `DecklistInput` holds beside the text, which stays its caller's: the last file read into it. Kept outside the
 * component, so a page that takes the box away and brings it back finds the file still there.
 */
export function useDecklistInput(text: string, setText: (text: string) => void) {
  /** The last file read into the box, and whether its text is on show (see `LoadedFile`). */
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [fileTextShown, setFileTextShown] = useState(false);
  /** The box refuses a paste past the server's limit whole, rather than cutting it. */
  const limit = useTextLimit(MAX_DECKLIST_CHARS);
  // The chip stands for the file only while the box still holds what the file put there: an edit, the sample deck or
  // Clear all make it a plain decklist again.
  const fileInBox = file !== null && file.text === text ? file : null;

  /** A CSV or .dek export becomes decklist text here, so the box shows what will be read. */
  function takeFile(contents: string, name: string): string | undefined {
    const read = decklistFromFile(contents);
    if (read.length > MAX_DECKLIST_CHARS) return charLimitError(MAX_DECKLIST_CHARS);
    limit.clearError();
    setText(read);
    setFile({ name, text: read });
    setFileTextShown(false);
  }

  return {
    text,
    setText,
    limit,
    fileInBox,
    fileTextShown,
    toggleFileText: () => setFileTextShown((shown) => !shown),
    takeFile,
    removeFile: () => {
      setText("");
      setFile(null);
    },
    /** A link the box can't import: `ImportGuide` says what to do, and a paste takes the link's place. */
    refusedLink: linkAdvice(text, "deck") !== null,
  };
}

/**
 * A deck from anywhere: the box for a list or a link, with each site's export steps, and a file under it. The parts are
 * siblings, so the form around them spaces them.
 */
export function DecklistInput({
  id,
  input,
  busy,
  tour,
  children,
}: {
  /** The box's id. Next keeps left pages in the document, so two pages with a box need two ids. */
  id: string;
  input: ReturnType<typeof useDecklistInput>;
  /** The list is being read. */
  busy: boolean;
  /** The screen's tour id: the box, with its "Where is it from?" list, carries `<tour>.paste`. */
  tour?: string;
  /** What the form asks between the box and the file. */
  children?: ReactNode;
}) {
  const { text, setText, limit, fileInBox, fileTextShown, refusedLink } = input;
  const textHidden = fileInBox !== null && !fileTextShown;
  return (
    <>
      {/* The label row, the box and any export steps, spaced as the form spaces the rest. */}
      <div data-tour={tour && `${tour}.paste`} className="flex flex-col gap-3">
        <ImportGuide kind="deck" label="Decklist" htmlFor={textHidden ? undefined : id} text={text} disabled={busy}>
          {!textHidden && (
            <Textarea
              id={id}
              rows={DECKLIST_ROWS}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                limit.clearError();
              }}
              onPaste={(e) => {
                if (refusedLink) e.currentTarget.select();
                limit.onPaste(e);
              }}
              maxLength={MAX_DECKLIST_CHARS}
              placeholder={PLACEHOLDER}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              // Phones get a shorter box, so the choice, the box and the button share one screen.
              className={cn(IMPORT_TEXT_BOX, "bg-background/60 max-sm:min-h-0 max-sm:h-36")}
            />
          )}
          {!textHidden && <TextLimitCount length={text.length} max={MAX_DECKLIST_CHARS} />}
          {!textHidden && limit.error && <ErrorText>{limit.error}</ErrorText>}
        </ImportGuide>
      </div>
      {children}
      {fileInBox ? (
        <LoadedFile
          name={fileInBox.name}
          lines={lineCount(fileInBox.text)}
          textShown={fileTextShown}
          onToggleText={input.toggleFileText}
          onRemove={input.removeFile}
          disabled={busy}
        />
      ) : (
        <FileDrop maxBytes={MAX_DECK_FILE_BYTES} disabled={busy} onFile={input.takeFile} />
      )}
    </>
  );
}
