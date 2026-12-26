"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "cn";
import Link from "next/link";
import type { Route } from "next";
import type {
  CollectionRowInput,
  CollectionTotals,
  ResolveCollectionResult,
  ResolvedCollectionRow,
  ResolvedTokenRow,
  TokenPrinting,
  UnresolvedCollectionRow,
} from "@mtg/core/contract";
import {
  appendCsvPage,
  collectionBatches,
  isKnownCollectionHeader,
  looksLikeBinary,
  looksLikeCsv,
  shareLink,
  splitCollectionRows,
} from "@mtg/core/parse";
import { withNewCards, type NewCards } from "@mtg/core/collection";
import { NewCardDecks } from "./new-card-decks";
import { importCollectionFromLinkAction } from "@/app/collection/actions";
import { FileDrop, IMPORT_TEXT_BOX, LoadedFile, lineCount } from "./file-drop";
import { ImportGuide } from "./import-guide";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress-bar";
import { Textarea } from "@/components/ui/textarea";
import { getApis } from "@/lib/api/client";
import { callAction } from "@/lib/api/call-action";
import { withCollectionWrite } from "@/lib/collection-lock";
import { COLLECTION_VISTA } from "@/lib/landing-art";
import { PageHero } from "@/components/ui/page-hero";
import { COLLECTION_MAX_IMPORT_ROWS, MAX_COLLECTION_PASTE_CHARS, SEAL_BUTTON, TEXT_LINK } from "@/lib/constants";
import { ErrorText } from "@/components/ui/error-text";
import { TextLimitCount, useTextLimit } from "@/components/ui/text-limit";
import {
  BROWSER_COLLECTION_DAYS,
  clearCollection,
  collectionTotals,
  MAX_UNMATCHED_KEPT,
  saveCollection,
  type UnmatchedLine,
} from "@/lib/collection-store";
import { CollectionSummary, count, Landed, UNMATCHED_SHOWN, unmatchedLabel, UnmatchedList, type Unmatched } from "./import-summary";
import { notifyCollectionChanged, type CollectionSource, type PendingMove } from "./use-collection-source";
import { useCollectionParser } from "./use-collection-parser";
import { reportClientError } from "@/lib/client-error-report";
import { countStep } from "@/lib/steps";
import { linkAdvice } from "@/lib/import-guides";
import { MAX_COLLECTION_ROWS_PER_CALL } from "@mtg/core/schemas";

/** The box's words where the import opens inside another form: short, so they fit its few rows on a phone. */
const IN_PLACE_PLACEHOLDER = "Paste a list, or a link to your collection";

const PLACEHOLDER = `4 Sol Ring (C21) 263
1 Swords to Plowshares (STA) 10 *F*
2 Arcane Signet
…`;

/** Data rows in downloaded CSV so far, for the progress bar: every line but the header. */
const csvDataRows = (csv: string) => Math.max(0, csv.split(/\r?\n/).filter((line) => line !== "").length - 1);

const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric" });

interface Problem {
  title: string;
  message: string;
  /** Lines behind the problem, listed under it: the unreadable ones when no line could be read. */
  lines?: UnmatchedLine[];
}

/** What an import saves: its cards, and its tokens with the printings that show them. */
type MatchedRows = Omit<ResolveCollectionResult, "unresolved">;

const copiesIn = (rows: readonly { quantity: number }[]) => rows.reduce((n, row) => n + row.quantity, 0);

const plural = (n: number, noun: string) => `${count(n)} ${noun}${n === 1 ? "" : "s"}`;

/** "Added 4 cards", "Added 4 cards and 2 tokens" or "Added 2 tokens". */
function addedText({ resolved, tokens }: MatchedRows): string {
  const parts = [resolved.length > 0 && plural(copiesIn(resolved), "card"), tokens.length > 0 && plural(copiesIn(tokens), "token")];
  return `Added ${parts.filter(Boolean).join(" and ")}`;
}

/** Whether an import joins the saved collection or takes its place. */
type ImportMode = "merge" | "replace";

/** ManaBox list rows an import left out, for the player to take in after all. */
interface LeftOut {
  rows: CollectionRowInput[];
  /** How "Include them" imports them: added to what was just imported, or as the player chose when nothing else was. */
  mode: ImportMode;
  /** Every card of the export was on a list, so nothing was imported. */
  nothingElse: boolean;
}

/** Two parts of one import as one report. */
const joinUnmatched = (first: Unmatched, second: Unmatched): Unmatched => ({
  lines: [...first.lines, ...second.lines].slice(0, MAX_UNMATCHED_KEPT),
  count: first.count + second.count,
});

/** What the import page adds to the import: its heading and the ways on once one is in. */
interface ImportPage {
  /** The page's heading, until an import is done and says so in its place. */
  heading: string;
  /** Sign-in that comes back to this page. */
  signInHref: Route;
  /** The player is on the way to Discover, not to a deck. */
  fromDiscovery: boolean;
  /** The deck the player came from, which an import goes back to. */
  deckHref: Route | null;
  /** The way back's name, where it isn't "Back to your deck". */
  backLabel?: string | undefined;
  /** Given by Discover, which the player opened this over: it takes focus as it opens, and its way on calls this. */
  onDiscover?: (() => void) | undefined;
  /** TopDeck.gg's decks count in the play rates the new-card check shows, so it is credited. */
  topdeck: boolean;
}

/** The collection as whoever shows the import reads it, so an import here changes what they see at once. */
interface ImportedInto {
  source: CollectionSource;
  setSource: (source: CollectionSource) => void;
}

/**
 * Importing a collection, as a page's opening sheet: the form, then how the import went and the ways on. The import page
 * is made of it, and Discover opens it in place.
 */
export function CollectionImport({ source, setSource, ...page }: ImportedInto & ImportPage) {
  return <Importer source={source} setSource={setSource} page={page} />;
}

/**
 * The same import inside another form (the build start's "Cards I own"): paste, link or file, with each site's steps.
 * Once it is in, only what still needs saying stays: cards left out and lines that didn't match. The form says the rest.
 */
export function CollectionImportInPlace({ source, setSource, onImported }: ImportedInto & { onImported: () => void }) {
  return <Importer source={source} setSource={setSource} page={null} onImported={onImported} />;
}

function Importer({
  source,
  setSource,
  page,
  onImported,
}: ImportedInto & {
  /** Null inside another form. */
  page: ImportPage | null;
  /** A collection was saved. */
  onImported?: () => void;
}) {
  const parse = useCollectionParser();
  const [text, setText] = useState("");
  /** The file the text came from, so the import can say what it is working on. */
  const [fileName, setFileName] = useState<string | null>(null);
  /** A file's text stays out of sight unless asked for: see `LoadedFile`. */
  const [fileTextShown, setFileTextShown] = useState(false);
  /** The paste box refuses a paste past its limit whole; a collection that large comes as a file. */
  const pasteLimit = useTextLimit(MAX_COLLECTION_PASTE_CHARS, "Upload the file instead.");
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  /** Lines that didn't match in the last import to the account, which doesn't keep them. */
  const [accountUnmatched, setAccountUnmatched] = useState<Unmatched | null>(null);
  const [mode, setMode] = useState<ImportMode>("merge");
  const [leftOut, setLeftOut] = useState<LeftOut | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  /** After an import the form folds behind "Add another export", so the result and the way on have the screen. */
  const [addingMore, setAddingMore] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    // The button that opened the form is gone: focus goes to the form, one Tab from its first control.
    if (addingMore) form.current?.focus();
  }, [addingMore]);
  const openedByDiscover = page?.onDiscover !== undefined;
  useEffect(() => {
    // The same for the button that opened the import. The form stands where that was, so the page holds still.
    if (openedByDiscover) form.current?.focus({ preventScroll: true });
  }, [openedByDiscover]);
  /**
   * The cards the last import added to a collection already in the account, for the check of the player's decks. Null
   * after a replace or a first import, where nothing says which cards are new. `id` restarts the checks.
   */
  const [added, setAdded] = useState<{ id: number; cards: NewCards } | null>(null);
  const importRun = useRef(0);
  /** The import run whose collection is saved: a throw after that point must not say the import failed. */
  const savedRun = useRef<number | null>(null);
  const signedIn = source.kind === "account" || (source.kind !== "loading" && source.signedIn);
  const hasCollection = source.kind === "browser" || source.kind === "account";

  /** Shows why nothing was imported. Returns false, an import's answer for "nothing saved". */
  const importFailed = (message: string): false => {
    setProblem({ title: "Couldn't import the collection", message });
    return false;
  };

  function emptyBox() {
    setText("");
    setFileName(null);
  }

  /** The last problem was about the last text; leaving it up makes the new text look wrong too. */
  function boxChanged() {
    setProblem(null);
    setLeftOut((left) => (left?.nothingElse ? null : left));
  }

  /** Imports what is in the box or the file. */
  function importText() {
    setLeftOut(null);
    return runImport(importExport, emptyBox);
  }

  /** Imports the ManaBox lists the last import left out. The box may hold a new export by now, which stays. */
  function includeLists({ rows, mode: listMode, nothingElse }: LeftOut) {
    return runImport(
      (current) => importRows(rows, listMode, current, { continues: !nothingElse }),
      () => {
        setLeftOut(null);
        if (nothingElse) emptyBox();
      },
    );
  }

  /**
   * Runs an import with its progress and problems. `importing` resolves to whether a collection was saved; `onSaved`
   * then clears what was imported.
   */
  async function runImport(importing: (current: () => boolean) => Promise<boolean>, onSaved?: () => void) {
    const id = ++importRun.current;
    const current = () => id === importRun.current;
    setProblem(null);
    setSuccess(null);
    setAddingMore(false);
    const fromDiscovery = page?.fromDiscovery ?? false;
    countStep("import_started", { fromDiscovery });
    try {
      if (!(await importing(current)) || !current()) return;
      countStep("import_succeeded", { fromDiscovery });
      onSaved?.();
      onImported?.();
      notifyCollectionChanged();
    } catch (error) {
      // A parse or call that throws (a worker crash, a storage error) must not leave the form stuck mid-import.
      if (!current()) return;
      // Only the browser saw this one: a call's own failure came back as a result, not a throw, and was ticketed there.
      reportClientError("collection.import", error, {
        context: { savedBeforeFailing: savedRun.current === id, fromFile: fileName !== null, signedIn, mode },
      });
      if (savedRun.current === id) {
        // The collection is in: say so, with what went wrong after, and clear the box so a retry can't add it twice.
        const issue = error instanceof Error && error.message ? error.message : "unknown error";
        setProblem({ title: "Collection saved", message: `Saved, but something went wrong: ${issue}` });
        onSaved?.();
        onImported?.();
        notifyCollectionChanged();
      } else {
        importFailed("Couldn't read that file. Try again.");
      }
    } finally {
      // Every path out of an import ends its progress, unless a newer import has taken the form over.
      if (current()) setProgress(null);
    }
  }

  async function importExport(current: () => boolean): Promise<boolean> {
    // A lone link is fetched first; what comes back is CSV and takes the same path as an uploaded file.
    let exported = text;
    if (shareLink(text)?.kind === "collection") {
      const downloaded = await downloadFromLink(text.trim(), current);
      if (downloaded === null) return false;
      exported = downloaded;
    }
    // A spreadsheet or image picked by mistake parses as garbage; say what it is instead of "no cards".
    if (looksLikeBinary(exported)) return importFailed("Not a text export. Upload a .csv, .tsv, .txt or .dek.");
    // Parsing a large export is slow enough to say so: the worker keeps the page responsive, not instant.
    setProgress({ label: "Reading the export", done: 0, total: 1 });
    const { rows, listRows } = await parse(exported);
    if (!current()) return false;
    if (rows.length === 0 && listRows.length > 0) {
      setLeftOut({ rows: listRows, mode, nothingElse: true });
      return false;
    }
    if (rows.length === 0) {
      if (fileName !== null && looksLikeCsv(exported, isKnownCollectionHeader)) return importFailed(`No cards in ${fileName}.`);
      return importFailed(
        fileName === null
          ? 'No cards found. Paste one card per line, like "4 Sol Ring (C21) 263", or upload a CSV export.'
          : `No cards found in ${fileName}. It should be a collection export, as a CSV or one card per line.`,
      );
    }
    const saved = await importRows(rows, mode, current);
    if (saved && listRows.length > 0) setLeftOut({ rows: listRows, mode: "merge", nothingElse: false });
    return saved;
  }

  /**
   * Matches parsed rows to cards and saves them; false after reporting why it couldn't. `continues`: these rows are the
   * rest of the last import, so the lines it couldn't match stay listed.
   */
  async function importRows(
    parsed: CollectionRowInput[],
    chosenMode: ImportMode,
    current: () => boolean,
    { continues = false }: { continues?: boolean } = {},
  ): Promise<boolean> {
    // With nothing saved there is nothing to add to.
    const saveMode = hasCollection ? chosenMode : "replace";
    if (parsed.length > COLLECTION_MAX_IMPORT_ROWS) {
      return importFailed(
        `That's ${count(parsed.length)} lines. Collections can have up to ${count(COLLECTION_MAX_IMPORT_ROWS)} lines for now.`,
      );
    }
    // Lines the server would refuse never go out: one of them would fail the whole batch it rides in.
    const { rows, skipped } = splitCollectionRows(parsed);
    const skippedLines: UnmatchedLine[] = skipped.map((rowNo) => ({ rowNo, name: null, reason: "INVALID" }));
    if (rows.length === 0) {
      setProblem({ title: "Couldn't import the collection", message: "No cards found.", lines: skippedLines });
      return false;
    }

    const resolved: ResolvedCollectionRow[] = [];
    const tokens: ResolvedTokenRow[] = [];
    const tokenPrintings: TokenPrinting[] = [];
    const unresolved: UnresolvedCollectionRow[] = [];
    let catalogEpoch = "";
    setProgress({ label: "Matching cards", done: 0, total: rows.length });
    for (let start = 0; start < rows.length; start += MAX_COLLECTION_ROWS_PER_CALL) {
      const result = await getApis().actions.resolveCollectionRows({ rows: rows.slice(start, start + MAX_COLLECTION_ROWS_PER_CALL) });
      if (!current()) return false;
      if (!result.ok) return importFailed(result.error.message);
      resolved.push(...result.data.resolved);
      tokens.push(...result.data.tokens);
      tokenPrintings.push(...result.data.tokenPrintings);
      unresolved.push(...result.data.unresolved);
      catalogEpoch = result.data.catalogEpoch;
      setProgress({ label: "Matching cards", done: Math.min(start + MAX_COLLECTION_ROWS_PER_CALL, rows.length), total: rows.length });
    }
    // Tokens join a collection of cards; they never start one or take its place.
    if (resolved.length === 0 && tokens.length > 0 && !(hasCollection && saveMode === "merge")) {
      return importFailed("Those are all tokens, and tokens are saved along with cards. Import an export that has your cards too.");
    }
    if (resolved.length === 0 && tokens.length === 0) {
      return importFailed("None of those lines matched a card, so nothing was imported. Check the card names and try again.");
    }

    const unmatched: Unmatched = {
      lines: [
        ...skippedLines,
        ...unresolved.map((u): UnmatchedLine => ({ rowNo: u.rowNo, name: u.input.name ?? null, reason: u.reason })),
      ].slice(0, MAX_UNMATCHED_KEPT),
      count: skippedLines.length + unresolved.length,
    };
    const matched: MatchedRows = { catalogEpoch, resolved, tokens, tokenPrintings };
    const saved = signedIn
      ? await saveToAccount(
          matched,
          continues && accountUnmatched ? joinUnmatched(accountUnmatched, unmatched) : unmatched,
          saveMode,
          current,
        )
      : await saveToBrowser(matched, unmatched, saveMode, current);
    if (!current() || !saved) return false;
    const id = importRun.current;
    setAdded((before) => {
      // "Include them" joins the batch it continues, if that one was an addition.
      if (continues) return before && { id, cards: withNewCards(before.cards, resolved, catalogEpoch) };
      return signedIn && saveMode === "merge" ? { id, cards: withNewCards(null, resolved, catalogEpoch) } : null;
    });
    setSuccess(hasCollection ? (saveMode === "merge" ? addedText(matched) : "Replaced your collection") : "Imported your collection");
    return true;
  }

  /**
   * Downloads a shared collection page by page. Each call to the server fetches a few export pages and says which to
   * ask for next. Returns the CSV, or null after reporting why it couldn't (or when a newer import took over).
   */
  async function downloadFromLink(url: string, current: () => boolean): Promise<string | null> {
    let csv = "";
    let page: number | null = 1;
    setProgress({ label: "Downloading the collection", done: 0, total: 0 });
    while (page !== null) {
      // Built outside the closure, which can't see `page` narrowed to a number. Typed, because `page` is reassigned
      // from this result and inference would loop.
      const input: Parameters<typeof importCollectionFromLinkAction>[0] = { url, page };
      const result: Awaited<ReturnType<typeof importCollectionFromLinkAction>> = await callAction(() =>
        importCollectionFromLinkAction(input),
      );
      if (!current()) return null;
      if (!result.ok) {
        importFailed(result.error.message);
        return null;
      }
      csv = appendCsvPage(csv, result.data.csv);
      const done = csvDataRows(csv);
      setProgress({ label: "Downloading from Archidekt", done, total: Math.max(done, result.data.totalRows ?? done) });
      page = result.data.nextPage;
    }
    return csv;
  }

  /**
   * Commits the selected account import; failed staging leaves both existing copies alone. Queued behind any other
   * collection write in this browser (another tab's import, or a browser collection still moving to the account), so a
   * replacement can't be undone by an older upload landing after it.
   */
  function saveToAccount(matched: MatchedRows, unmatched: Unmatched, saveMode: ImportMode, current: () => boolean): Promise<boolean> {
    return withCollectionWrite(
      () => commitToAccount(matched, unmatched, saveMode, current),
      () => setProgress({ label: "Waiting for another upload of your collection to finish", done: 0, total: 0 }),
    );
  }

  async function commitToAccount(
    { resolved, tokens }: MatchedRows,
    unmatched: Unmatched,
    saveMode: ImportMode,
    current: () => boolean,
  ): Promise<boolean> {
    if (!current()) return false;
    let importId: string | null = null;
    let totals: CollectionTotals | null = null;
    const batches = collectionBatches(resolved, tokens);
    const total = resolved.length + tokens.length;
    let done = 0;
    setProgress({ label: "Saving to your account", done, total });
    for (const [index, batch] of batches.entries()) {
      const result = await getApis().actions.saveCollectionBatch({
        importId,
        sourceApp: "text",
        mode: saveMode,
        ...batch,
        final: index === batches.length - 1,
      });
      if (!current()) return false;
      if (!result.ok) {
        importFailed(result.error.message);
        return false;
      }
      importId = result.data.importId;
      totals = result.data.totals;
      done += batch.rows.length + batch.tokens.length;
      setProgress({ label: "Saving to your account", done, total });
    }
    // The final batch committed: the collection is in the account from here on.
    savedRun.current = importRun.current;
    // Only a committed replacement supersedes a browser copy still waiting to move to the account.
    if (saveMode === "replace") await clearCollection();
    setAccountUnmatched(unmatched);
    setSource(totals ? { kind: "account", totals } : { kind: "none", signedIn: true });
    return true;
  }

  async function saveToBrowser(
    { catalogEpoch, resolved, tokens, tokenPrintings }: MatchedRows,
    unmatched: Unmatched,
    saveMode: ImportMode,
    current: () => boolean,
  ): Promise<boolean> {
    try {
      const stored = await saveCollection(
        { catalogEpoch, rows: resolved, tokens, tokenPrintings, unmatched: unmatched.lines, unmatchedCount: unmatched.count },
        saveMode,
      );
      if (!current()) return false;
      savedRun.current = importRun.current;
      setSource({ kind: "browser", signedIn: false, collection: stored });
      return true;
    } catch {
      importFailed("This browser wouldn't save the collection. Private browsing can block storage; try a regular window.");
      return false;
    }
  }

  const importing = progress !== null;
  const textHidden = fileName !== null && !fileTextShown;
  // A large export is tens of thousands of lines, and the form re-renders on every progress tick.
  const fileLines = useMemo(() => (fileName === null ? 0 : lineCount(text)), [fileName, text]);
  const isLink = shareLink(text)?.kind === "collection";
  /** A link this box can't import: `ImportGuide` says what to do, and a paste takes the link's place. */
  const refusedLink = linkAdvice(text, "collection") !== null;

  const box = !textHidden && (
    <Textarea
      id="collection-text"
      rows={page ? 8 : undefined}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        setFileName(null);
        boxChanged();
        pasteLimit.clearError();
      }}
      onPaste={(e) => {
        if (refusedLink) e.currentTarget.select();
        pasteLimit.onPaste(e);
      }}
      maxLength={MAX_COLLECTION_PASTE_CHARS}
      placeholder={page ? PLACEHOLDER : IN_PLACE_PLACEHOLDER}
      aria-describedby={page ? "collection-text-hint" : undefined}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      disabled={importing}
      // Inside a form the box keeps a few lines' height: the text box sizes itself to its words, not its rows.
      className={cn(IMPORT_TEXT_BOX, !page && "min-h-22")}
    />
  );
  const boxLimit = !textHidden && (
    <>
      <TextLimitCount length={text.length} max={MAX_COLLECTION_PASTE_CHARS} />
      {pasteLimit.error && <ErrorText>{pasteLimit.error}</ErrorText>}
    </>
  );
  const fileChip = fileName !== null && (
    <LoadedFile
      name={fileName}
      lines={fileLines}
      textShown={fileTextShown}
      tooLargeToShow={text.length > MAX_COLLECTION_PASTE_CHARS}
      onToggleText={() => setFileTextShown((shown) => !shown)}
      onRemove={() => {
        emptyBox();
        boxChanged();
      }}
      disabled={importing}
    />
  );
  const fileDrop = fileName === null && (
    <FileDrop
      compact={page === null}
      disabled={importing}
      onFile={(contents, name) => {
        boxChanged();
        pasteLimit.clearError();
        setText(contents);
        setFileName(name);
        setFileTextShown(false);
      }}
    />
  );
  /** How the import is going, what stopped it and the cards it left out. */
  const report = (
    <>
      {progress && (
        <div className="flex flex-col gap-1.5" aria-live="polite">
          <p className="text-sm tabular-nums">
            {/* Before a download says how large it is, there is nothing to count against. */}
            {progress.total > 0 ? `${progress.label}: ${count(progress.done)} of ${count(progress.total)}` : `${progress.label}…`}
          </p>
          <ProgressBar value={progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0} label="Collection import" />
        </div>
      )}
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>{problem.title}</AlertTitle>
          <AlertDescription>
            <p>{problem.message}</p>
            {problem.lines && problem.lines.length > 0 && (
              <ul className="flex flex-col gap-1">
                {problem.lines.slice(0, UNMATCHED_SHOWN).map((line, index) => (
                  <li key={`${line.rowNo}-${index}`}>{unmatchedLabel(line)}</li>
                ))}
                {problem.lines.length > UNMATCHED_SHOWN && <li>and {count(problem.lines.length - UNMATCHED_SHOWN)} more</li>}
              </ul>
            )}
          </AlertDescription>
        </Alert>
      )}
      {leftOut && !importing && <ListsLeftOut leftOut={leftOut} onInclude={() => void includeLists(leftOut)} />}
    </>
  );
  const submitDisabled = !text.trim() || refusedLink || importing || source.kind === "loading";

  if (!page) {
    if (success) {
      return (
        <div className="flex flex-col gap-3">
          {report}
          <UnmatchedList
            unmatched={
              source.kind === "browser"
                ? { lines: source.collection.unmatched, count: source.collection.unmatchedCount }
                : accountUnmatched
            }
          />
        </div>
      );
    }
    return (
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void importText();
        }}
      >
        <ImportGuide
          kind="collection"
          label="Your collection"
          htmlFor={textHidden ? undefined : "collection-text"}
          text={text}
          disabled={importing}
        >
          {fileChip}
          {box}
          {boxLimit}
        </ImportGuide>
        {report}
        <div className={cn("grid gap-3", fileName === null && "grid-cols-2")}>
          {fileDrop}
          <Button type="submit" size="lg" disabled={submitDisabled}>
            {importing ? "Importing…" : "Add my cards"}
          </Button>
        </div>
      </form>
    );
  }

  const waysOn = {
    fromDiscovery: page.fromDiscovery,
    deckHref: page.deckHref,
    backLabel: page.backLabel,
    onDiscover: page.onDiscover,
  };

  return (
    <PageHero
      id="collection-import-heading"
      heading={success ? <Landed text={success} /> : page.heading}
      vista={COLLECTION_VISTA}
      slimArt
      landscapeArt={success !== null}
      intro={
        <>
          {/* Where the cards are kept, until there is a collection: its summary says it from then on. */}
          {!hasCollection && (
            // It holds its place until this browser and the account have been read, so nothing moves when they have.
            <p className={cn("text-sm", source.kind === "loading" && "invisible")}>
              {signedIn ? (
                "Your cards are saved to your account."
              ) : (
                <>
                  Your cards stay in this browser for {BROWSER_COLLECTION_DAYS} days.{" "}
                  <Link href={page.signInHref} className={TEXT_LINK}>
                    Sign in
                  </Link>{" "}
                  to keep them.
                </>
              )}
            </p>
          )}
          {source.kind === "browser" && (
            <CollectionSummary
              totals={collectionTotals(source.collection)}
              note={
                !source.signedIn ? (
                  <>
                    Saved in this browser until {day(source.collection.expiresAt)}.{" "}
                    <Link href={page.signInHref} className={TEXT_LINK}>
                      Sign in
                    </Link>{" "}
                    to keep it.
                  </>
                ) : source.moveFailed ? (
                  "Couldn't move it to your account yet. It stays in this browser, and the next visit tries again."
                ) : (
                  "Moving it to your account…"
                )
              }
              unmatched={{ lines: source.collection.unmatched, count: source.collection.unmatchedCount }}
              success={success}
              {...waysOn}
            />
          )}
          {source.kind === "account" && (
            <CollectionSummary
              totals={source.totals}
              note={`Saved to your account. Updated ${day(Date.parse(source.totals.updatedAt))}.${source.pending ? ` ${pendingNote(source.pending)}` : ""}`}
              unmatched={accountUnmatched}
              success={success}
              {...waysOn}
            >
              {added && added.cards.copies.size > 0 && <NewCardDecks key={added.id} newCards={added.cards} topdeck={page.topdeck} />}
            </CollectionSummary>
          )}
        </>
      }
    >
      {success && !addingMore ? (
        <div className="flex flex-col items-start gap-3">
          {leftOut && <ListsLeftOut leftOut={leftOut} onInclude={() => void includeLists(leftOut)} />}
          <Button type="button" size="lg" variant="outline" className="max-sm:w-full" onClick={() => setAddingMore(true)}>
            Add another export
          </Button>
        </div>
      ) : (
        <form
          ref={form}
          tabIndex={-1}
          className="flex flex-col gap-3 outline-none"
          onSubmit={(e) => {
            e.preventDefault();
            void importText();
          }}
        >
          <ImportGuide
            kind="collection"
            label={hasCollection ? (mode === "merge" ? "Add a new export" : "Replace with a new export") : "Collection import"}
            htmlFor={textHidden ? undefined : "collection-text"}
            text={text}
            disabled={importing}
          >
            {fileChip}
            {fileDrop}
            {!textHidden && (
              <p id="collection-text-hint" className="text-sm">
                {fileName === null ? "Or paste a list, or a link to a public Archidekt collection." : "The file's text."}
              </p>
            )}
            {box}
            {boxLimit}
          </ImportGuide>
          {report}
          {hasCollection && (
            <fieldset disabled={importing} className="flex flex-col gap-2">
              <legend className="sr-only">How to import</legend>
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="radio"
                  name="import-mode"
                  value="merge"
                  checked={mode === "merge"}
                  onChange={() => setMode("merge")}
                  className="accent-primary"
                />
                Add to my collection
              </label>
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="radio"
                  name="import-mode"
                  value="replace"
                  checked={mode === "replace"}
                  onChange={() => setMode("replace")}
                  className="accent-primary"
                />
                Replace my collection
              </label>
            </fieldset>
          )}
          <div>
            <button
              type="submit"
              className={cn(SEAL_BUTTON, "disabled:pointer-events-none disabled:opacity-50 disabled:shadow-none max-sm:w-full sm:min-w-56")}
              disabled={submitDisabled}
            >
              {importing
                ? "Importing…"
                : hasCollection
                  ? mode === "merge"
                    ? "Add to collection"
                    : "Replace collection"
                  : isLink
                    ? "Import from link"
                    : "Import collection"}
            </button>
          </div>
        </form>
      )}
    </PageHero>
  );
}

/** Says how many cards of an import were on ManaBox lists and left out, with the choice to take them after all. */
function ListsLeftOut({ leftOut, onInclude }: { leftOut: LeftOut; onInclude: () => void }) {
  const copies = leftOut.rows.reduce((n, row) => n + row.quantity, 0);
  return (
    <Alert variant="warning">
      <AlertTitle className="font-semibold">
        {leftOut.nothingElse ? "Every card is on a ManaBox list" : `${count(copies)} ${copies === 1 ? "card" : "cards"} left out`}
      </AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <span>
          {leftOut.nothingElse
            ? "Lists are often wish lists, so nothing was imported yet."
            : "They're on ManaBox lists, which are often wish lists."}
        </span>
        <Button type="button" size="sm" variant="outline" onClick={onInclude}>
          Include them
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** What the account summary says about a browser collection that hasn't reached the account yet. */
function pendingNote({ totals, failed }: PendingMove): string {
  const cards = `${count(totals.totalQuantity)} ${totals.totalQuantity === 1 ? "card" : "cards"} imported in this browser`;
  return failed
    ? `${cards} couldn't move into it yet and aren't counted here; the next visit tries again.`
    : `${cards} ${totals.totalQuantity === 1 ? "is" : "are"} still moving into it and aren't counted here yet.`;
}
