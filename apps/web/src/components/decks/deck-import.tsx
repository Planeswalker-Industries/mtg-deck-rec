"use client";

import { useEffect, useRef, useState } from "react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import type { CardId, DeckId } from "@mtg/core/contract";
import { needsCommanderPick } from "@mtg/core/commander";
import { deckPrintings, deckSize, heldDeck, listedPrintings, makeDeckId, type ReadDeck } from "@mtg/core/journey";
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
import { useDeckReading, useOwnDrafts } from "@/components/deck/use-deck-reading";
import { VisibilityChoice } from "@/components/decks/deck-visibility";
import { suggestedDeckName } from "@/components/decks/save-deck-sheet";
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
import { useSignInReturn } from "@/lib/use-sign-in-return";

const NAME_ID = "import-deck-name";
const SEAL_OFF = "disabled:pointer-events-none disabled:opacity-50";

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
  const drafts = useOwnDrafts();
  const reading = useDeckReading(drafts);
  const deck = heldDeck(reading.state);
  const isReading = reading.state.status === "reading";
  const readError = reading.state.status === "failed" ? reading.state.message : null;
  /** Another with each reading, so the lines to fix and the commander picker start afresh. */
  const version = deck?.version;
  /** The id the list just read is saved under, however often Save is pressed: it stays one deck. */
  const deckId = useRef<DeckId | null>(null);
  const [editing, setEditing] = useState(true);
  const [saving, setSaving] = useState(false);
  const busy = isReading || saving;
  const [saveError, setSaveError] = useState<string | null>(null);
  /** The name as typed; null while the deck goes by its commanders'. Kept, like the visibility, while the list is edited. */
  const [typedName, setTypedName] = useState<string | null>(null);
  const [isPublic, setIsPublic] = useState(true);
  /** Known on arrival: a player who came back signed out gets the form, and the save stays kept for their next try. */
  const [cameBack] = useState(resumeSave && signedIn);
  /** Back from signing in: the save the player asked for is finished here, or waits here if it failed. */
  const { state: comeback, retry } = useSignInReturn({ asked: cameBack, signedIn, take: takePendingSave, run: (kept) => send(kept) });

  const analysis = deck?.analysis ?? null;
  const unmatched = deck?.lines.filter((l) => l.resolution.status !== "resolved") ?? [];
  const picking = !editing && analysis !== null && needsCommanderPick(analysis.issues);
  const confirming = !editing && analysis !== null && !picking;

  /** Reads a list. False when it couldn't be read, or Clear came first: the box and the deck stay as they were. */
  async function read(list: string, skipped: readonly string[] = [], importedFrom: ReadDeck["importedFrom"] = null): Promise<boolean> {
    setSaveError(null);
    const awaited = await reading.read(list);
    if (!awaited) return false;
    const { asked, result: r } = awaited;
    if (!r.ok || r.data.lines.length === 0) {
      const message = r.ok ? "No cards found. Paste one card per line, like 1 Sol Ring." : r.error.message;
      reading.send({ type: "failed", message });
      return false;
    }
    const { text: readText, lines, analysis: analyzed, leftOut } = r.data;
    setText(readText);
    deckId.current = makeDeckId();
    reading.send({
      type: "landed",
      slot: "pasted",
      deck: {
        version: asked.version,
        text: readText,
        lines,
        analysis: analyzed,
        importedFrom: r.data.importedFrom ?? importedFrom,
        skipped: [...skipped, ...leftOut],
      },
    });
    setEditing(analyzed === null);
    return true;
  }

  /** The unmatched lines are all fixed or skipped: the rest is read again. */
  async function settleLines(fixes: LineFixes): Promise<boolean> {
    if (!deck) return false;
    if (deck.lines.every(({ line }) => fixes.get(line.lineNo) === null)) {
      reading.send({ type: "emptied", message: "No cards left in this list. Paste another one." });
      return true;
    }
    return read(applyLineFixes(deck.lines, fixes), [...deck.skipped, ...skippedLines(deck.lines, fixes)], deck.importedFrom);
  }

  async function pickCommanders(picked: readonly CardId[]) {
    if (deck) await read(decklistOf(withCommanders(deck.lines, picked)), deck.skipped, deck.importedFrom);
  }

  /** Goes to sign in with the whole save, visibility included, kept for after it. */
  const signInFor = (pending: PendingSave) => router.push(signInToSave(pending, IMPORT_DECK_HREF) as Route);

  /** Saves the deck and opens its page. Resolves to why it couldn't, or null. */
  async function send(pending: PendingSave, slug = "deck"): Promise<string | null> {
    const r = await getApis().actions.saveDeck(pendingSaveInput(pending));
    if (r.ok) {
      router.replace(`/decks/${slug}/${r.data.code}` as Route);
      return null;
    }
    // The session ended since the page loaded. The error stays for a player who comes Back without signing in.
    if (r.error.code === "UNAUTHENTICATED") signInFor(pending);
    return r.error.message;
  }

  async function saveImported() {
    if (!analysis || !deck || busy) return;
    const name = (typedName ?? suggestedDeckName(analysis)).trim();
    if (!name) return;
    const printings = deckPrintings(analysis.deck, listedPrintings(deck.lines));
    deckId.current ??= makeDeckId();
    const pending: PendingSave = { deckId: deckId.current, name, deck: analysis.deck, isPublic, bracket: null, printings };
    if (!signedIn) {
      signInFor(pending);
      return;
    }
    setSaving(true);
    setSaveError(null);
    const failure = await send(pending, analysis.commanderKey.commanders[0]?.slug);
    // Still busy on success, so a second press can't save the deck again while its page opens.
    if (failure === null) return;
    setSaving(false);
    setSaveError(failure);
  }

  if (cameBack && comeback.status !== "nothing") {
    return (
      <div className={SHEET_STACK}>
        {comeback.status === "failed" ? (
          <Sheet aria-labelledby="deck-import-unsaved" className="flex flex-col items-start gap-4">
            <h1 id="deck-import-unsaved" className={PAGE_TITLE}>
              {comeback.kept.name} isn&apos;t saved yet
            </h1>
            <ErrorText>{comeback.message}</ErrorText>
            <button type="button" className={cn(SEAL_BUTTON, SEAL_OFF)} onClick={retry}>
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
          intro={
            <p data-wide-only className="max-sm:hidden">
              Links to public decks on {LINK_SITES_TEXT} work too.
            </p>
          }
        >
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim() && !decklist.refusedLink && !busy) void read(text);
            }}
          >
            <DecklistInput id="import-decklist" input={decklist} busy={busy} />
            {readError && <ErrorText>{readError}</ErrorText>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={cn(SEAL_BUTTON, SEAL_OFF)} disabled={!text.trim() || decklist.refusedLink || busy}>
                Continue
              </button>
              {text && (
                <Button
                  type="button"
                  size="lg"
                  variant="ghost"
                  onClick={() => {
                    setText("");
                    drafts.change({ type: "cleared", slots: ["pasted"] });
                    reading.send({ type: "cleared" });
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
          </form>
        </PageHero>
      )}
      {isReading && <ShuffleDeck label="Reading your decklist" />}
      {editing && unmatched.length > 0 && (
        <LineFixList
          key={version}
          lines={unmatched}
          onSettled={settleLines}
          outdated={text !== deck?.text}
          outdatedNote="You edited the decklist. Press Continue to read it again."
        />
      )}
      {picking && (
        <CommanderPick
          key={version}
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
            key={version}
            deck={{ ...deck, analysis }}
            name={typedName ?? suggestedDeckName(analysis)}
            onName={setTypedName}
            isPublic={isPublic}
            onVisibility={setIsPublic}
            signedIn={signedIn}
            saving={saving}
            error={saveError}
            onSave={() => void saveImported()}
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
  deck: ReadDeck & { analysis: NonNullable<ReadDeck["analysis"]> };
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
              <p className={cn(SECTION_TITLE, "text-(--wood-ink) shade-on-art")}>
                {commanders.map(displayName).join(" and ")}
                {companion && <CompanionName companion={companion} className="block text-lg" />}
              </p>
              <div className="flex items-center gap-3 text-(--wood-ink) shade-on-art">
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
          {!signedIn && <p className="text-sm text-muted-foreground">You will be asked to sign in to save.</p>}
        </form>
      </div>
    </Sheet>
  );
}
