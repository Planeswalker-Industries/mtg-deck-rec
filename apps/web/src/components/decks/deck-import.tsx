"use client";

import { useEffect, useRef, useState } from "react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import type { CardId } from "@mtg/core/contract";
import { needsCommanderPick } from "@mtg/core/commander";
import { deckPrintings, deckSize, listedPrintings } from "@mtg/core/journey";
import {
  applyLineFixes,
  decklistOf,
  pendingSaveInput,
  SHARE_SITE_NAMES,
  skippedLines,
  withCommanders,
  type LineFixes,
  type PendingSave,
} from "@mtg/core/parse";
import { MAX_DECK_NAME_CHARS } from "@mtg/core/schemas";
import { cn } from "cn";
import { CommanderPlate, CompanionName } from "@/components/cards/commander-plate";
import { ColorIdentity } from "@/components/deck/color-identity";
import { CommanderPick } from "@/components/deck/commander-pick";
import { DecklistInput, useDecklistInput } from "@/components/deck/decklist-input";
import { LineFixList } from "@/components/deck/line-fix-list";
import { ResolutionIssues } from "@/components/deck/resolution-issues";
import { ShuffleDeck } from "@/components/deck/shuffle-deck";
import { VisibilityChoice } from "@/components/decks/deck-visibility";
import { suggestedDeckName } from "@/components/decks/save-deck-button";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHero } from "@/components/ui/page-hero";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import { IMPORT_DECK_HREF, PAGE_TITLE, SEAL_BUTTON, SEAL_OUTLINE_BUTTON, SECTION_TITLE, TEXT_LINK } from "@/lib/constants";
import { LINK_SITES_TEXT } from "@/lib/import-guides";
import { signInToSave, takePendingSave } from "@/lib/pending-save";
import { readDecklist, type ImportedFrom, type ReadDecklist } from "@/lib/read-decklist";

const NAME_ID = "import-deck-name";
const SEAL_OFF = "disabled:pointer-events-none disabled:opacity-50";

/** The deck as last read, with the pasted lines it is read without: left out as headings, or skipped by the player. */
interface ImportedDeck extends ReadDecklist {
  skipped: readonly string[];
}

/**
 * My decks' import: a deck from another site becomes a saved deck, without the upgrade steps. Next keeps this page alive
 * once it is left, so each fresh link to it starts with an empty box; Back finds the deck as it was.
 */
export function DeckImport(props: { signedIn: boolean; resumeSave: boolean }) {
  const { bfcacheId } = useRouter();
  return <DeckImportSession key={bfcacheId} {...props} />;
}

/**
 * The box, then whatever the list still needs (lines that match no card, a commander), then the deck to name and save.
 * Nothing is saved before Save is pressed: a new deck is public. The deck never touches the collection, and its cards are
 * all the player's own choice, so none is marked as the app's.
 */
function DeckImportSession({ signedIn, resumeSave }: { signedIn: boolean; resumeSave: boolean }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const decklist = useDecklistInput(text, setText);
  const [deck, setDeck] = useState<ImportedDeck | null>(null);
  /** Counts readings, so the lines to fix and the commander picker start afresh with each. */
  const [reading, setReading] = useState(0);
  const [editing, setEditing] = useState(true);
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** The name as typed; null while the deck goes by its commanders'. Kept, like the visibility, while the list is edited. */
  const [typedName, setTypedName] = useState<string | null>(null);
  const [isPublic, setIsPublic] = useState(true);
  /** Back from signing in: the save the player asked for is finished here, or waits here if it failed. */
  const [resuming, setResuming] = useState(resumeSave && signedIn);
  const [resumed, setResumed] = useState<PendingSave | null>(null);
  const resumeStarted = useRef(false);

  const analysis = deck?.analysis ?? null;
  const unmatched = deck?.lines.filter((l) => l.resolution.status !== "resolved") ?? [];
  const picking = !editing && analysis !== null && needsCommanderPick(analysis.issues);
  const confirming = !editing && analysis !== null && !picking;

  /** Reads a list. False when it couldn't be read: the box and the deck stay as they were. */
  async function read(list: string, skipped: readonly string[] = [], importedFrom: ImportedFrom | null = null): Promise<boolean> {
    setBusy("reading");
    setReadError(null);
    setSaveError(null);
    const r = await readDecklist(list);
    setBusy(null);
    if (!r.ok || r.data.lines.length === 0) {
      setReadError(r.ok ? "No cards found. Paste one card per line, like 1 Sol Ring." : r.error.message);
      return false;
    }
    setText(r.data.text);
    setDeck({ ...r.data, importedFrom: r.data.importedFrom ?? importedFrom, skipped: [...skipped, ...r.data.leftOut] });
    setReading((n) => n + 1);
    setEditing(r.data.analysis === null);
    return true;
  }

  /** The unmatched lines are all fixed or skipped: the rest is read again. */
  async function settleLines(fixes: LineFixes): Promise<boolean> {
    if (!deck) return false;
    if (deck.lines.every(({ line }) => fixes.get(line.lineNo) === null)) {
      setDeck(null);
      setReadError("No cards left in this list. Paste another one.");
      return true;
    }
    return read(applyLineFixes(deck.lines, fixes), [...deck.skipped, ...skippedLines(deck.lines, fixes)], deck.importedFrom);
  }

  async function pickCommanders(picked: readonly CardId[]) {
    if (deck) await read(decklistOf(withCommanders(deck.lines, picked)), deck.skipped, deck.importedFrom);
  }

  /** Saves the deck and opens its page, or goes to sign in first with the whole save, visibility included, kept for it. */
  async function save(pending: PendingSave, slug = "deck") {
    const signIn = () => router.push(signInToSave(pending, IMPORT_DECK_HREF) as Route);
    if (!signedIn) return signIn();
    setBusy("saving");
    setSaveError(null);
    const r = await getApis().actions.saveDeck(pendingSaveInput(pending));
    // Still busy on success, so a second press can't save the deck again while its page opens.
    if (r.ok) return router.replace(`/decks/${slug}/${r.data.code}` as Route);
    setBusy(null);
    setSaveError(r.error.message);
    // The session ended since the page loaded. The error stays for a player who comes Back without signing in.
    if (r.error.code === "UNAUTHENTICATED") signIn();
  }

  function saveImported() {
    if (!analysis || !deck || busy) return;
    const name = (typedName ?? suggestedDeckName(analysis)).trim();
    if (!name) return;
    void save(
      { name, deck: analysis.deck, isPublic, bracket: null, printings: deckPrintings(analysis.deck, listedPrintings(deck.lines)) },
      analysis.commanderKey.commanders[0]?.slug,
    );
  }

  useEffect(() => {
    if (!resuming || resumeStarted.current) return;
    resumeStarted.current = true;
    const finish = async () => {
      const pending = takePendingSave();
      if (pending) {
        setResumed(pending);
        await save(pending);
      }
      setResuming(false);
    };
    void finish();
    // Once, on arrival; save is rebuilt with every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resuming]);

  if (resumed || resuming) {
    return (
      <div className={SHEET_STACK}>
        {saveError && resumed ? (
          <Sheet aria-labelledby="deck-import-unsaved" className="flex flex-col items-start gap-4">
            <h1 id="deck-import-unsaved" className={PAGE_TITLE}>
              {resumed.name} isn&apos;t saved yet
            </h1>
            <ErrorText>{saveError}</ErrorText>
            <button type="button" className={cn(SEAL_BUTTON, SEAL_OFF)} disabled={busy !== null} onClick={() => void save(resumed)}>
              Try again
            </button>
          </Sheet>
        ) : (
          <ShuffleDeck label="Saving your deck" />
        )}
      </div>
    );
  }

  return (
    <div className={SHEET_STACK}>
      {editing && (
        <PageHero
          id="deck-import-heading"
          heading="Import a deck"
          slimArt
          aside="Bring a deck you already play."
          intro={<p className="max-sm:hidden">Paste a list, upload a file, or paste a link to a public deck on {LINK_SITES_TEXT}.</p>}
        >
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim() && !decklist.refusedLink && !busy) void read(text);
            }}
          >
            <DecklistInput id="import-decklist" input={decklist} busy={busy !== null} />
            {readError && <ErrorText>{readError}</ErrorText>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={cn(SEAL_BUTTON, SEAL_OFF)} disabled={!text.trim() || decklist.refusedLink || busy !== null}>
                Continue
              </button>
              {text && (
                <Button
                  type="button"
                  size="lg"
                  variant="ghost"
                  onClick={() => {
                    setText("");
                    setDeck(null);
                    setReadError(null);
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
          </form>
        </PageHero>
      )}
      {busy === "reading" && <ShuffleDeck label="Reading your decklist" />}
      {editing && unmatched.length > 0 && (
        <LineFixList
          key={reading}
          lines={unmatched}
          onSettled={settleLines}
          outdated={text !== deck?.text}
          outdatedNote="You edited the decklist. Press Continue to read it again."
        />
      )}
      {picking && (
        <CommanderPick
          key={reading}
          candidates={analysis.commanderCandidates ?? []}
          issues={analysis.issues}
          onPick={pickCommanders}
          onEditList={() => setEditing(true)}
        />
      )}
      {picking && readError && (
        <Sheet as="div" padding="compact">
          <ErrorText>{readError}</ErrorText>
        </Sheet>
      )}
      {confirming && deck && (
        <>
          <ConfirmDeck
            key={reading}
            deck={{ ...deck, analysis }}
            name={typedName ?? suggestedDeckName(analysis)}
            onName={setTypedName}
            isPublic={isPublic}
            onVisibility={setIsPublic}
            signedIn={signedIn}
            saving={busy === "saving"}
            error={saveError}
            onSave={saveImported}
            onEditList={() => setEditing(true)}
          />
          {/* An existing deck saves as it is: what's off about it is said, and stops nothing. */}
          <ResolutionIssues skipped={deck.skipped} issues={analysis.issues} />
        </>
      )}
    </div>
  );
}

function ConfirmDeck({
  deck: { analysis, lines, importedFrom },
  name,
  onName,
  isPublic,
  onVisibility,
  signedIn,
  saving,
  error,
  onSave,
  onEditList,
}: {
  deck: ImportedDeck & { analysis: NonNullable<ImportedDeck["analysis"]> };
  name: string;
  onName: (name: string) => void;
  isPublic: boolean;
  onVisibility: (isPublic: boolean) => void;
  signedIn: boolean;
  saving: boolean;
  error: string | null;
  onSave: () => void;
  onEditList: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { commanders } = analysis.commanderKey;
  const cards = deckSize(analysis.deck);
  const companionLine = lines.find((l) => l.line.section === "companion" && l.resolution.status === "resolved");
  const companion = companionLine?.resolution.status === "resolved" ? companionLine.resolution.card : null;

  // The deck takes the form's place, further up the page than the button that brought it: go to its top.
  useEffect(() => {
    window.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, []);

  return (
    <Sheet aria-labelledby="deck-confirm-heading" className="flex flex-col gap-4">
      <h1 id="deck-confirm-heading" ref={heading} tabIndex={-1} className={cn(PAGE_TITLE, "outline-none")}>
        Save your deck
      </h1>
      <div className="grid gap-4 max-lg:max-w-xl lg:grid-cols-2 lg:gap-8">
        <div className="flex flex-col gap-4">
          <CommanderPlate as="div" commanders={commanders} companion={companion} priority>
            <div className="flex min-h-28 flex-col justify-between gap-3 p-4 sm:min-h-32 sm:p-6">
              <p className={cn(SECTION_TITLE, "text-(--wood-ink) text-on-art")}>
                {commanders.map(displayName).join(" and ")}
                {companion && <CompanionName companion={companion} className="block text-lg" />}
              </p>
              <div className="flex items-center gap-3 text-(--wood-ink) text-on-art">
                <ColorIdentity identity={analysis.colorIdentity} />
                <span>
                  <span className="font-mono">{cards}</span> {cards === 1 ? "card" : "cards"}
                </span>
              </div>
            </div>
          </CommanderPlate>
          {importedFrom && (
            <p className="text-sm text-muted-foreground">
              Imported from{" "}
              <a href={importedFrom.url} target="_blank" rel="noreferrer" className={TEXT_LINK}>
                {SHARE_SITE_NAMES[importedFrom.source]}
              </a>
            </p>
          )}
        </div>
        <form
          className="flex flex-col gap-4 max-lg:border-t max-lg:border-seam max-lg:pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            onSave();
          }}
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor={NAME_ID} className="font-semibold">
              Deck name
            </Label>
            <Input id={NAME_ID} value={name} onChange={(e) => onName(e.target.value)} maxLength={MAX_DECK_NAME_CHARS} autoComplete="off" />
          </div>
          <VisibilityChoice isPublic={isPublic} onChange={onVisibility} />
          {error && <ErrorText>{error}</ErrorText>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={cn(SEAL_BUTTON, SEAL_OFF)} disabled={saving || name.trim() === ""}>
              {saving ? "Saving…" : "Save deck"}
            </button>
            <button type="button" className={cn(SEAL_OUTLINE_BUTTON, SEAL_OFF)} disabled={saving} onClick={onEditList}>
              Edit decklist
            </button>
          </div>
          {!signedIn && <p className="text-sm text-muted-foreground">You&apos;ll sign in to save it; the deck comes with you.</p>}
        </form>
      </div>
    </Sheet>
  );
}
