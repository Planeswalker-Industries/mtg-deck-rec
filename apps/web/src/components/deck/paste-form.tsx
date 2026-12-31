"use client";

import { useEffect, useLayoutEffect, useRef, useTransition, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import type { CardId, CardSummary } from "@mtg/core/contract";
import { needsCommanderPick } from "@mtg/core/commander";
import type { LineFixes } from "@mtg/core/parse";
import { capBlocksSpend, ownedModeFor } from "@mtg/core/scoring";
import { cn } from "cn";
import { CollectionUnchecked } from "@/components/collection/collection-unchecked";
import { OpenDeckBar } from "@/components/decks/open-deck-bar";
import { deckNameFor } from "@/components/decks/save-deck-sheet";
import { PageTour } from "@/components/tour/page-tour";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { PageHero } from "@/components/ui/page-hero";
import { SHEET_STACK } from "@/components/ui/sheet";
import { getApis } from "@/lib/api/client";
import { BUILD_COMMANDER_PARAM, BUILT_DECK_HREF, ROUND_HREF, savedRoundHref, TEXT_LINK } from "@/lib/constants";
import { collectionCounts } from "@/lib/deck-collection";
import { FEATURED_DECKS } from "@/lib/featured-decks";
import { LINK_SITES_TEXT } from "@/lib/import-guides";
import { FORM_RETURN_HREF } from "@/lib/pending-save";
import { RESUME_PARAM, RESUME_ROUND } from "@/lib/save-return";
import { BUILDING_COPY, OPENING_COPY } from "./build/build-view";
import { useDeckSession } from "./deck-session";
import { DecklistInput, useDecklistInput } from "./decklist-input";
import { LineFixList } from "./line-fix-list";
import { FINISHING_SAVE_COPY, ImportedFrom, ReadingFailure, ReadingIssues, SAVE_FAILED } from "./reading-notes";
import { ResumeDeckDialog } from "./resume-deck-dialog";
import { RoundWarnings } from "./round-warnings";
import { ShuffleDeck } from "./shuffle-deck";
import { StartSettings } from "./start-settings";
import { UnsavedGuard } from "./unsaved-guard";
import type { SubmitRead } from "./use-deck-reading";
import { useRoundStart } from "./use-round-start";

/** Basic lands' type lines start so ("Basic Land", "Basic Snow Land"): a fitted list keeps them, as every player owns them. */
const BASIC_TYPE_PREFIX = "Basic ";

/**
 * The page at /upgrade: the decklist box, with what stands between a list and its round (the lines that matched no card and
 * the two warnings). The round is on a page of its own, whose pencil opens this one on its list. `about`: how the tool works
 * (`ToolAbout`).
 */
export function PasteFormPage({ about }: { about: ReactNode }) {
  const router = useRouter();
  const { bfcacheId } = router;
  const searchParams = useSearchParams();
  // ?commander=<slug> opens a featured deck; an unknown one falls through to the deck from the last visit.
  const commanderSlug = searchParams.get(BUILD_COMMANDER_PARAM);
  const featured = commanderSlug !== null ? FEATURED_DECKS.find((d) => d.slug === commanderSlug) : undefined;
  const { source, collectionLoaded, collectionRefreshing, collectionOn, tool, gate, deckBuild, openDeck, saves, ...session } =
    useDeckSession();
  const { analysis } = tool;
  const isReading = tool.reading.status === "reading";
  const round = useRoundStart("form", { linked: featured !== undefined });
  /** The built deck's page is on its way, for a list fitted to the collection. */
  const [building, startBuilding] = useTransition();
  const leaving = round.leaving || building;
  /** An open saved deck comes back as itself, not as a list. */
  const returnHref = openDeck ? savedRoundHref(openDeck.code) : FORM_RETURN_HREF;
  const importHref = `/collection/import?next=${encodeURIComponent(returnHref)}` as Route;
  /** The account couldn't be asked: they may have a collection, so nothing here offers to import one. */
  const uncheckedCollection = source.kind === "none" && source.checkFailed === true;
  const decklist = useDecklistInput(tool.text, tool.setText);
  const form = useRef<HTMLFormElement>(null);
  const bracketSelect = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    router.prefetch(ROUND_HREF);
  }, [router]);

  // Before paint, so a deck that is put down never shows. ?resume=round is the tool's own way back, from a collection
  // import: the deck carries on, and the last one is offered even when it is saved.
  useLayoutEffect(() => {
    session.arriveAtForm(bfcacheId, {
      own: searchParams.get(RESUME_PARAM) === RESUME_ROUND,
      bringsDeck: featured !== undefined,
    });
    // Once for each visit: the session's functions are new with every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bfcacheId]);

  // A featured deck is read at once, when the collection is known, so owned-only suggestions apply from the first load.
  const opensFeatured = useRef(false);
  useEffect(() => {
    if (!featured || !collectionLoaded || opensFeatured.current) return;
    opensFeatured.current = true;
    void tool.submitFeatured(featured.decklist).then((outcome) => {
      if (outcome.status === "read" && outcome.analysis) round.beginRound(outcome.analysis);
    });
    // Once, for the link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [featured, collectionLoaded]);

  /** Analyzes the decklist box. A decklist that couldn't be read keeps the form, with the error. */
  async function analyze() {
    gate.send({ type: "asked", asked: "analyze" });
    const outcome = await tool.submit();
    if (outcome.status !== "read") return;
    // The admin home's usage numbers: a journey started from a pasted deck. A count, so a failure is let go.
    void getApis().actions.recordJourneyStart({ kind: "paste" });
    round.startRound(outcome);
  }

  /** The unmatched lines are all fixed or skipped: the deck is read again and goes on as it would have. */
  async function settleLines(fixes: LineFixes): Promise<boolean> {
    const outcome = await tool.fixLines(fixes);
    if (outcome.status !== "read") return false;
    const picks = outcome.analysis !== null && needsCommanderPick(outcome.analysis.issues);
    const at = gate.now();
    if (at.status === "form" && at.asked === "fit" && !picks) await fitRead(outcome);
    else round.startRound(outcome);
    return true;
  }

  /**
   * Fits a list to the collection: the list fixes the commander and the bracket, its owned cards (and its
   * basic lands, assumed owned) are kept, and the build fills the rest from the collection.
   */
  async function fitToCollection() {
    gate.send({ type: "asked", asked: "fit" });
    const outcome = await tool.submit({ recs: false });
    if (outcome.status === "read") await fitRead(outcome);
  }

  /** The fit itself, once the list is read; nothing while a line of it matched no card. */
  async function fitRead(outcome: SubmitRead) {
    if (!outcome.analysis) return;
    const commanders = outcome.analysis.commanderKey.commanders;
    if (commanders.length === 0) return;
    const asked = tool.asked();
    gate.send({ type: "fitting" });
    const counts = await collectionCounts(source);
    if (!tool.stillFor(asked)) return;
    if (!counts.ok) {
      // Fitting to a collection nobody could read would keep none of the list's cards: the form stays, with why.
      tool.blockRead(counts.error.message);
      gate.send({ type: "sentBack" });
      return;
    }
    const owned = counts.data;
    const cards = new Map<CardId, CardSummary>();
    for (const { resolution } of outcome.lines) if (resolution.status === "resolved") cards.set(resolution.card.id, resolution.card);
    const entries = outcome.analysis.deck.cards.filter((c) => c.section === "main");
    const kept = entries.flatMap((entry) => {
      const basic = cards.get(entry.cardId)?.typeLine.startsWith(BASIC_TYPE_PREFIX) ?? false;
      const quantity = basic ? entry.quantity : Math.min(entry.quantity, owned.get(entry.cardId) ?? 0);
      return quantity > 0 ? [{ ...entry, quantity }] : [];
    });
    void deckBuild.build({
      commanders,
      bracket: outcome.bracket ?? outcome.analysis.estimatedBracket,
      competitive: tool.competitive,
      kept,
      list: { entries, cards },
      ...(tool.budget ? { budget: tool.budget } : {}),
    });
    // Back from the built deck finds the form with the list in its box, and no question about it.
    gate.send({ type: "sentBack" });
    gate.send({ type: "waved" });
    startBuilding(() => router.push(BUILT_DECK_HREF));
  }

  /** Cancel: back to the deck that was read. A list being read, and a round about to start on one, are let go. */
  function cancelEdit() {
    tool.cancelRead();
    gate.send({ type: "cleared" });
    session.leaveForm();
  }

  /** What was said on the way in: a saved deck that couldn't be opened, or a save that failed after signing in. */
  const refused = gate.state.status === "form" ? gate.state.refused : null;
  const arrivalError = refused ?? (saves.returnError !== null ? `${SAVE_FAILED} ${saves.returnError}` : null);
  /**
   * The deck from the last visit goes back in the box on arrival, and the player is asked whether to carry on with it.
   * Once they answer or wave the question away it stays answered, and the box keeps whatever they chose.
   */
  const mayAsk = gate.state.status === "form" && !gate.state.waved && !featured && !collectionRefreshing;
  const canRead = tool.text.trim() !== "" && !decklist.refusedLink && !isReading && !leaving;

  return (
    <div className={SHEET_STACK}>
      {openDeck && <OpenDeckBar deck={openDeck} onClose={tool.closeSavedDeck} />}
      <PageHero
        id="deck-input-heading"
        heading="Upgrade a deck"
        intro={
          <>
            {/* Phones go straight to the choice and the box: the heading says enough there. */}
            <p data-wide-only className="max-sm:hidden">
              Links to public decks on {LINK_SITES_TEXT} work too.
            </p>
            {tool.showsRestoredDeck && <p className="text-sm text-muted-foreground">Your last decklist is still here.</p>}
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {/* The tour waits for the collection, which decides what its budget step lights, and for a list's lines to be settled. */}
          {collectionLoaded && !collectionRefreshing && tool.unresolvedLines.length === 0 && <PageTour id="deck-start" afterFirstDeck />}
          {uncheckedCollection && <CollectionUnchecked retrying={collectionRefreshing} />}
          {tool.collectionMode === null && source.kind === "none" && !uncheckedCollection && (
            <p className="text-sm text-muted-foreground">
              <Link href={importHref} className={cn(TEXT_LINK, "font-semibold")}>
                Import your collection
              </Link>
            </p>
          )}
          <form
            ref={form}
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (capBlocksSpend(tool.budget)) return;
              void analyze();
            }}
          >
            <DecklistInput id="decklist" input={decklist} busy={isReading} tour="deck-start">
              <StartSettings
                bracket={tool.startBracket}
                onBracket={tool.changeBracket}
                competitive={{ on: tool.competitive, onChange: tool.changeCompetitive }}
                budget={tool.budget}
                onBudget={tool.changeBudget}
                importHref={tool.collectionMode === null && !uncheckedCollection ? importHref : null}
                bracketRef={bracketSelect}
                /*
                 * "Use my collection". Off sets the collection aside; on applies it (T091): owned cards only at a $0 budget,
                 * owned cards first otherwise, then cards they don't own within the budget. The budget moves with the setting
                 * and the setting with the budget (`settingForBudget`, `budgetForSetting` in the deck tool).
                 */
                {...(tool.collectionMode === null
                  ? {}
                  : {
                      collection: {
                        on: collectionOn,
                        onChange: (on: boolean) => tool.changeCollectionMode(on ? ownedModeFor(tool.budget) : "off"),
                      },
                    })}
                tour="deck-start"
              />
            </DecklistInput>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="lg" className="lit" disabled={!canRead || capBlocksSpend(tool.budget)}>
                {isReading ? "Reading decklist…" : "Analyze deck"}
              </Button>
              {collectionOn && tool.ownedOnly && (
                <Button type="button" size="lg" variant="outline" disabled={!canRead} onClick={() => void fitToCollection()}>
                  Fit it to my collection
                </Button>
              )}
              <Button type="button" size="lg" variant="outline" onClick={tool.loadSample}>
                Use sample deck
              </Button>
              {tool.text && (
                <Button type="button" size="lg" variant="ghost" onClick={session.clearAll}>
                  Clear
                </Button>
              )}
              {/* While a list is read, Cancel is on the shuffle, which covers this one. */}
              {analysis && !isReading && (
                <Button type="button" size="lg" variant="ghost" onClick={cancelEdit}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
          {isReading && (
            <ShuffleDeck label="Reading your decklist">
              {analysis && (
                <Button type="button" size="lg" variant="ghost" className="pointer-events-auto" onClick={cancelEdit}>
                  Cancel
                </Button>
              )}
            </ShuffleDeck>
          )}
        </div>
      </PageHero>
      {session.isFinishingSave && (
        <p role="status" className="text-sm text-muted-foreground">
          {FINISHING_SAVE_COPY.label}
        </p>
      )}
      {arrivalError && <ErrorText>{arrivalError}</ErrorText>}
      <ImportedFrom />
      <ReadingFailure />
      {tool.unresolvedLines.length > 0 && (
        <LineFixList key={tool.round} lines={tool.unresolvedLines} onSettled={settleLines} outdated={tool.linesOutdated} />
      )}
      <ReadingIssues />
      {about}

      <UnsavedGuard />
      <RoundWarnings
        form={form}
        bracketSelect={bracketSelect}
        onProceed={(deck) => void round.beginOrWarnBudget(deck)}
        onRaise={round.beginRound}
      />
      {tool.restoredDeck && tool.showsRestoredDeck && mayAsk && (
        <ResumeDeckDialog
          name={tool.restoredDeck.name ?? (tool.restoredDeck.commanders.length > 0 ? deckNameFor(tool.restoredDeck.commanders) : null)}
          onYes={() => void analyze()}
          onNo={session.clearAll}
          onDismiss={() => gate.send({ type: "waved" })}
        />
      )}
      {round.leaving && <ShuffleDeck {...OPENING_COPY} loader />}
      {building && <ShuffleDeck {...BUILDING_COPY} />}
    </div>
  );
}
