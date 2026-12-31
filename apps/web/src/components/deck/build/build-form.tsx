"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { CardSummary, DeckBudget } from "@mtg/core/contract";
import { budgetForSetting, capBlocksSpend, ownedModeFor, ownedOnlyBudget } from "@mtg/core/scoring";
import { cn } from "cn";
import { CollectionImportInPlace } from "@/components/collection/collection-import";
import { CollectionUnchecked } from "@/components/collection/collection-unchecked";
import { CommanderPicker } from "@/components/rater/commander-picker";
import { PageLoading } from "@/components/ui/page-loading";
import { SHEET_STACK } from "@/components/ui/sheet";
import { getApis } from "@/lib/api/client";
import { ANY_DEFAULT_BUDGET, readBudgetPref, writeBudgetPref, type BudgetPrefMode } from "@/lib/budget-prefs";
import { bracketOfParam, buildFormHref, buildImportHref, commanderSlugOf } from "@/lib/build-return";
import { collectionTotals } from "@/lib/collection-store";
import {
  BUILD_AMOUNTS_OPEN,
  BUILD_AMOUNTS_PARAM,
  BUILD_BRACKET_PARAM,
  BUILD_CEDH_ON,
  BUILD_CEDH_PARAM,
  BUILD_COLLECTION_ON,
  BUILD_COLLECTION_PARAM,
  BUILD_COMMANDER_PARAM,
  BUILD_DECK_HREF,
  BUILD_DEFAULT_BRACKET,
  BUILT_DECK_HREF,
  SEAL_BUTTON,
  START_BUILD,
  START_PARAM,
} from "@/lib/constants";
import { partnerFieldLabel } from "@/lib/labels";
import type { BuildPopular } from "@/lib/server/commander-index";
import { countCommanderPick } from "@/lib/steps";
import { useLiveReducer } from "@/lib/use-live-reducer";
import { BuildFrom, NoneOwned, PickedNotOwned, Spending, type BuildSource } from "../build-from";
import { useDeckSession } from "../deck-session";
import { PopularCommanders, useOwnedPopular } from "../popular-commanders";
import { SaveFailure } from "../reading-notes";
import { SelectedCommander } from "../selected-commander";
import { ShuffleDeck } from "../shuffle-deck";
import { BracketRow, BudgetGroup } from "../start-settings";
import { changeStart, type CollectionMode } from "../deck-context";
import { BuildStart } from "./build-start";
import { BUILDING_COPY } from "./build-view";
import { CommanderCostWarning } from "./commander-cost-warning";
import { useCommanderCost } from "./use-commander-cost";

/** A new query for the form's address: nothing is loaded and no history entry is added. */
const replaceAddress = (href: string) => window.history.replaceState(null, "", href);

/** The form's address without one of its parameters. */
function dropParam(name: string) {
  const params = new URLSearchParams(window.location.search);
  if (!params.has(name)) return;
  params.delete(name);
  const rest = params.toString();
  replaceAddress(rest ? `${BUILD_DECK_HREF}?${rest}` : BUILD_DECK_HREF);
}

type BuildFormProps = {
  /** The commanders a `/build?commander=<slug>` link names, resolved on the server; null without one. */
  prefill: CardSummary[] | null;
  /** Build's Popular commanders (`PopularCommanders`); null when they couldn't be read. */
  popular: BuildPopular | null;
  /** How the tool works (`ToolAbout`). */
  about: ReactNode;
};

/**
 * The page at /build. Next keeps it as it was for Back, so a link to it (a push, not Back) starts a fresh form, and so does
 * a link naming a commander followed on the form itself, where the page's id stays the same.
 */
export function BuildFormPage(props: BuildFormProps) {
  const { bfcacheId } = useRouter();
  const params = useSearchParams();
  // Hidden behind another page, the form keeps what its own address said.
  const isHere = usePathname() === BUILD_DECK_HREF;
  const [seen, setSeen] = useState({ bfcacheId, commander: params.get(BUILD_COMMANDER_PARAM) });
  /** The commander the form put in its own address as it built: no link. */
  const [own, setOwn] = useState<string | null>(null);
  const [links, setLinks] = useState(0);
  const commander = isHere ? params.get(BUILD_COMMANDER_PARAM) : seen.commander;
  if (seen.bfcacheId !== bfcacheId || seen.commander !== commander) {
    setSeen({ bfcacheId, commander });
    // The address losing its commander (a pick changed) is not a new link. Counted while the id stands still, so the same
    // commander linked twice starts twice.
    if (seen.bfcacheId === bfcacheId && commander !== null && commander !== own) setLinks(links + 1);
  }
  return <BuildForm key={`${bfcacheId} ${links}`} {...props} onOwnCommander={setOwn} />;
}

function BuildForm({ prefill, popular, about, onOwnCommander }: BuildFormProps & { onOwnCommander: (slug: string | null) => void }) {
  const router = useRouter();
  // What the address asks for as the form opens. After that the form is the player's.
  const params = useSearchParams();
  const [asked] = useState(() => ({
    collection: params.get(BUILD_COLLECTION_PARAM) === BUILD_COLLECTION_ON,
    bracket: bracketOfParam(params.get(BUILD_BRACKET_PARAM)),
    competitive: params.get(BUILD_CEDH_PARAM) === BUILD_CEDH_ON,
    amounts: params.get(BUILD_AMOUNTS_PARAM) === BUILD_AMOUNTS_OPEN,
  }));
  const { tool, deckBuild, source, setSource, collectionLoaded, collectionRefreshing, collectionOn, copies, owns } = useDeckSession();
  const form = useLiveReducer(changeStart, {
    bracket: asked.bracket ?? BUILD_DEFAULT_BRACKET,
    competitive: asked.competitive,
    budget: undefined,
  });
  const { bracket, competitive, budget } = form.state;

  // A Discover result's Build link: the build is from the collection, whatever the switch was left at.
  const collectionApplied = useRef(false);
  useLayoutEffect(() => {
    if (!asked.collection || collectionApplied.current) return;
    collectionApplied.current = true;
    tool.applyCollection();
  }, [asked, tool]);

  /** The commanders picked (both partners of a pair from a link); Build deck builds them. */
  const [picked, setPicked] = useState<CardSummary[] | null>(prefill && prefill.length > 0 ? prefill : null);
  // Every way of picking lands here: the picker, a tile, a link. One opened from Discover stays Discover's.
  useEffect(() => {
    if (picked) countCommanderPick(picked.map((card) => card.id));
  }, [picked]);
  /** A pick changed by hand is no longer the link's: following that link again counts as a new one and starts it. */
  function dropLinkedCommander() {
    onOwnCommander(null);
    dropParam(BUILD_COMMANDER_PARAM);
  }

  /** The next thing to press is Build deck: focus goes there once it takes a press. */
  const focusBuildAfterPick = useRef(false);
  function focusBuildNext() {
    focusBuildAfterPick.current = true;
  }
  /** A Popular commanders tile picks its commanders as its link would have, without loading the page again. */
  function pickLinked(commanders: CardSummary[]) {
    focusBuildNext();
    setPicked(commanders);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  /** The tile that was pressed unmounts with the grid; focus goes on to Build deck, the next step, not the page. */
  const buildButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // A button waiting on the collection takes focus once it lands.
    if (!focusBuildAfterPick.current || !picked || buildButton.current?.disabled) return;
    focusBuildAfterPick.current = false;
    buildButton.current?.focus({ preventScroll: true });
  }, [picked, source.kind]);

  /** "Build from" without a collection: the player's choice on this visit. With one, it is the collection setting. */
  const [askedOwned, setAskedOwned] = useState(asked.collection);
  const buildFrom: BuildSource = (tool.collectionMode === null ? askedOwned : collectionOn) ? "owned" : "any";
  /** The import is open in the form: "Cards I own" with no collection. It stays to say what it left out. */
  const [importOpen, setImportOpen] = useState(false);
  const uncheckedCollection = source.kind === "none" && source.checkFailed === true;
  if (!importOpen && buildFrom === "owned" && source.kind === "none" && !uncheckedCollection) setImportOpen(true);
  /** "Up to an amount" once the player chose a Spending or typed an amount; null follows the budget. */
  const [amountChosen, setAmountChosen] = useState<boolean | null>(asked.amounts ? true : null);
  const spendingAmount = amountChosen ?? (!ownedOnlyBudget(budget) || capBlocksSpend(budget));
  /** The amounts they had before "Only my cards", put back when they ask to spend again. */
  const lastAmounts = useRef<DeckBudget | undefined>(undefined);

  /**
   * The budget follows the list the build draws on, each remembered in this browser (`budget-prefs.ts`): opening the form
   * or switching lists fills the fields with that list's budget. Waits until the collection is known, so the fields don't
   * flash the Any card budget first.
   */
  const budgetPrefMode: BudgetPrefMode | null = !collectionLoaded ? null : collectionOn ? "collection" : "any";
  const appliedBudgetPref = useRef<BudgetPrefMode | null>(null);
  /** A budget typed before the list was known: kept for that list once it is, rather than replaced by its stored one. */
  const typedBudget = useRef<{ budget: DeckBudget | undefined } | null>(null);
  // Before paint, so Spending never shows the other list's amounts for a frame.
  useLayoutEffect(() => {
    if (budgetPrefMode === null || budgetPrefMode === appliedBudgetPref.current) return;
    appliedBudgetPref.current = budgetPrefMode;
    if (typedBudget.current) {
      writeBudgetPref(budgetPrefMode, typedBudget.current.budget);
      typedBudget.current = null;
      return;
    }
    form.send({ budget: readBudgetPref(budgetPrefMode) });
  }, [budgetPrefMode, form]);
  /** A budget typed here: used now and remembered for the list it was typed under. */
  function chooseBudget(next: DeckBudget | undefined) {
    // Typing keeps the fields open, a $0 on the way to $0.50 included.
    if (budgetPrefMode === "collection") setAmountChosen(true);
    form.send({ budget: next });
    if (budgetPrefMode) writeBudgetPref(budgetPrefMode, next);
    else typedBudget.current = { budget: next };
  }
  /** The collection setting is the round's too, but its budget here is the form's own. Returns the budget it leaves. */
  function changeCollectionMode(mode: CollectionMode): DeckBudget | undefined {
    tool.setCollectionMode(mode);
    return form.send({ budget: budgetForSetting(mode, form.now().budget, readBudgetPref("any"), ANY_DEFAULT_BUDGET) }).budget;
  }
  /**
   * "Build from". With a collection it is the collection setting, and the budget follows to the list's own (the effect
   * above); without one, "Cards I own" opens the import. The commander and Bracket stay as they are.
   */
  function chooseBuildFrom(from: BuildSource) {
    if (from === buildFrom) return;
    setAskedOwned(from === "owned");
    setAmountChosen(null);
    if (from === "any") setImportOpen(false);
    if (tool.collectionMode === null) return;
    changeCollectionMode(from === "owned" ? ownedModeFor(readBudgetPref("collection")) : "off");
  }
  /** Building from their cards: spend nothing ($0 each), or up to the two amounts, which start where they left them. */
  function chooseSpending(amount: boolean) {
    if (amount === spendingAmount) return;
    setAmountChosen(amount);
    if (!amount) lastAmounts.current = form.now().budget;
    let next = changeCollectionMode(amount ? "first" : "only");
    const last = lastAmounts.current;
    if (amount && last && !ownedOnlyBudget(last)) {
      form.send({ budget: last });
      next = last;
    }
    writeBudgetPref("collection", next);
  }
  /** The import in the form landed: the build draws on it, and focus goes on to Build deck. */
  function importedInPlace() {
    changeCollectionMode(ownedModeFor(readBudgetPref("collection")));
    if (picked) focusBuildNext();
  }

  /** The built deck's page is on its way. */
  const [leaving, startLeaving] = useTransition();
  useEffect(() => {
    router.prefetch(BUILT_DECK_HREF);
  }, [router]);
  /**
   * Builds the picked commander with the form's settings and goes to its page; false when there's nothing picked or the
   * budget forbids it. The settings stay in the form's own address, so Back finds them after a reload too. `linked`: a link
   * asked for it, so the page takes the link's place, and Back goes to where the link was.
   */
  function buildPicked({ linked = false } = {}): boolean {
    const now = form.now();
    if (!picked || capBlocksSpend(now.budget)) return false;
    void deckBuild.build({
      commanders: picked,
      bracket: now.bracket,
      competitive: now.competitive,
      ...(now.budget ? { budget: now.budget } : {}),
    });
    void getApis().actions.recordJourneyStart({ kind: "build" });
    if (!linked) {
      onOwnCommander(commanderSlugOf(picked));
      replaceAddress(
        buildFormHref({ commanders: picked, bracket: now.bracket, competitive: now.competitive, fromCollection: buildFrom === "owned" }),
      );
    }
    startLeaving(() => (linked ? router.replace(BUILT_DECK_HREF) : router.push(BUILT_DECK_HREF)));
    return true;
  }
  /** `start=build` (Discover's Build Now): the linked commander is built at once, when its settings are known. */
  const [starting, setStarting] = useState(() => params.get(START_PARAM) === START_BUILD && picked !== null);
  const started = useRef(false);
  const buildReady = budgetPrefMode !== null && (!asked.collection || tool.collectionMode !== "off");
  useEffect(() => {
    if (!starting || !buildReady || started.current) return;
    started.current = true;
    if (buildPicked({ linked: true })) return;
    // The settings don't allow it, which leaves the form.
    dropParam(START_PARAM);
    queueMicrotask(() => setStarting(false));
    // Once, when the settings are in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [starting, buildReady]);

  /**
   * The commander box takes focus on arrival and after Change, but not on arrival where focusing it lists the
   * collection's commanders over the form.
   */
  const [focusPicker, setFocusPicker] = useState<boolean | null>(null);
  if (focusPicker === null && collectionLoaded) setFocusPicker(buildFrom !== "owned");
  /** The collection as the commander fields search it, while the build draws on it. */
  const ownedSearch = buildFrom === "owned" ? (tool.ownedOnly ?? undefined) : undefined;
  const ownedCount = useMemo(() => {
    if (buildFrom !== "owned") return null;
    if (source.kind === "account") return source.totals.uniqueCards;
    return source.kind === "browser" ? collectionTotals(source.collection).uniqueCards : null;
  }, [buildFrom, source]);
  const ownedPopular = useOwnedPopular(popular, copies);
  /** Picked commanders the collection doesn't hold, said while the build draws on it. */
  const notOwned = buildFrom === "owned" && copies && picked ? picked.filter((card) => !owns(card.id)) : [];
  /** The commanders a build would buy, against what may be spent: asked while the amounts are on screen. */
  const spendShown = buildFrom === "any" || (tool.collectionMode !== null && spendingAmount);
  const commanderCost = useCommanderCost(
    !starting && collectionLoaded && spendShown && picked
      ? {
          bought: buildFrom === "any" ? picked : notOwned,
          request: { commanders: picked, bracket, competitive, budget },
          ownership: tool.buildOwnership,
        }
      : null,
  );
  /** One tap on the warning: the limit goes up to the sum it offers, and Build deck is next. */
  function raiseSpend(spendUsd: number) {
    chooseBudget({ ...form.now().budget, spendUsd });
    buildButton.current?.focus({ preventScroll: true });
  }
  const costWarning = commanderCost && <CommanderCostWarning cost={commanderCost} onRaise={raiseSpend} />;

  // The built deck's page opens as this book.
  if (starting) return <PageLoading shape="book" {...BUILDING_COPY} view="build" />;

  return (
    <div className={SHEET_STACK}>
      <SaveFailure />
      <BuildStart
        popular={
          popular && (
            <PopularCommanders popular={popular} ownedTiles={ownedPopular} onPick={pickLinked} className={picked ? "max-lg:hidden" : ""} />
          )
        }
      >
        <div className="flex flex-col gap-4">
          {/* All there is to fill in, for the tour. */}
          <div data-tour="build-start.form" className="flex flex-col gap-4">
            {picked ? (
              <>
                <SelectedCommander
                  commanders={picked}
                  onChange={() => {
                    setPicked(null);
                    setFocusPicker(true);
                    dropLinkedCommander();
                  }}
                />
                {notOwned.length > 0 && <PickedNotOwned commanders={notOwned} onBuildFromAny={() => chooseBuildFrom("any")} />}
              </>
            ) : (
              <CommanderPicker
                autoFocus={focusPicker === true}
                ownedOnly={ownedSearch}
                none={
                  ownedSearch
                    ? (query) => (
                        <NoneOwned
                          query={query}
                          onBuild={(card) => {
                            chooseBuildFrom("any");
                            focusBuildNext();
                            setPicked([card]);
                          }}
                        />
                      )
                    : undefined
                }
                onPick={(card) => setPicked([card])}
              />
            )}
            {/* A commander that can share the command zone opens a second field; Change on the plate clears both. */}
            {picked?.length === 1 && picked[0]?.partner && (
              <CommanderPicker
                key={picked[0].id}
                partnerFor={picked[0]}
                label={partnerFieldLabel[picked[0].partner].label}
                placeholder={partnerFieldLabel[picked[0].partner].placeholder}
                ownedOnly={ownedSearch}
                onPick={(card) => setPicked((current) => (current?.length === 1 && current[0] ? [current[0], card] : current))}
              />
            )}
            <BuildFrom value={collectionLoaded ? buildFrom : null} onChange={chooseBuildFrom} ownedCount={ownedCount}>
              {buildFrom === "owned" && uncheckedCollection && !importOpen && <CollectionUnchecked retrying={collectionRefreshing} />}
              {importOpen && <CollectionImportInPlace source={source} setSource={setSource} onImported={importedInPlace} />}
            </BuildFrom>
            {buildFrom === "any" ? (
              <BudgetGroup
                budget={budget}
                onBudget={chooseBudget}
                // The way through the import and back keeps the commander and the Bracket.
                importHref={tool.ownedOnly ? null : buildImportHref({ commanders: picked ?? [], bracket, competitive })}
                fill
                tour="build-start"
                note={costWarning}
              />
            ) : (
              tool.collectionMode !== null && (
                <Spending
                  amount={spendingAmount}
                  onAmount={chooseSpending}
                  budget={budget}
                  onBudget={chooseBudget}
                  tour="build-start"
                  note={costWarning}
                />
              )
            )}
            <BracketRow
              fill
              bracket={bracket}
              onBracket={(next) => void form.send({ bracket: next })}
              competitive={{ on: competitive, onChange: (on) => void form.send({ competitive: on }) }}
            />
          </div>
          {/* The page's main action, so the seal. The Bracket and budget are read at the tap, so a change after the pick still counts. */}
          <button
            type="button"
            ref={buildButton}
            className={cn(SEAL_BUTTON, "w-full disabled:pointer-events-none disabled:opacity-50")}
            disabled={
              leaving ||
              picked === null ||
              !collectionLoaded ||
              (buildFrom === "owned" && tool.collectionMode === null) ||
              capBlocksSpend(budget)
            }
            onClick={() => buildPicked()}
          >
            Build deck
          </button>
        </div>
      </BuildStart>
      {about}
      {/* The built deck's page opens under the same shuffle. */}
      {leaving && <ShuffleDeck {...BUILDING_COPY} />}
    </div>
  );
}
