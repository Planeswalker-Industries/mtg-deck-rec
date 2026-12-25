"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "cn";
import { ChevronDown, LoaderCircle } from "lucide-react";
import type { AddResult, BuildResult, CutResult, DeckAnalysis, RecContext, Result } from "@mtg/core/contract";
import { tallyCache, type DeckStatsReport } from "@mtg/core/journey";
import {
  DEFAULT_UPGRADES_LIMIT,
  keptCards,
  playedUpgrades,
  roleSurplus,
  upgradeSetProblem,
  upgradesThatHold,
  type PlayedUpgrade,
  type UpgradeDeck,
  type UpgradeSetProblem,
} from "@mtg/core/shop";
import { PriceTag } from "@/components/cards/buy-price";
import { usePreloadCardImages } from "@/components/cards/dealt-card";
import { SwapPair, SwapPairLoading } from "@/components/cards/swap-pair";
import { SourceLinks } from "@/components/cards/deck-sources";
import type { BuySaveState } from "@/components/decks/buy-buttons";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tip";
import { getApis } from "@/lib/api/client";
import { BuyStore, useCartStore } from "@/lib/cart-store";
import { useCardTagsRequest } from "@/lib/card-tags";
import { displayName } from "@/lib/cards";
import { ADDS_PER_TYPE, FOCUS_RING, MS_PER_S, PHONE_HIT_AREA, SECTION_TITLE, TIP_TEXT } from "@/lib/constants";
import { formatUsd } from "@/lib/format";
import { CLOSED_AT_S, ScoreRing } from "../deck-stats/score-ring";
import { deckStatsReport } from "../deck-stats/use-deck-stats";
import { buyLinesOf, UpgradeCart } from "../journey/upgrades";
import { upgradeContext } from "./upgrade-context";
import { buildCards, buildEntries } from "./use-deck-build";

/** The totals a player can hold all the upgrades to; "any" holds them to none. */
const UPGRADE_BUDGETS = [5, 10, 25, "any"] as const;
type UpgradeBudget = (typeof UPGRADE_BUDGETS)[number];
/** A first guess at the total a player with a finished deck would spend, to be tested. */
const DEFAULT_UPGRADE_BUDGET_USD: UpgradeBudget = 10;

type Answer = [Result<AddResult>, Result<CutResult>];

/**
 * The built page's offer of upgrades, under the summary of a deck the collection supplies in full: cards decks with this
 * commander run that the player doesn't own, each beside a card those decks run less (`playedUpgrades`), the set checked
 * against the deck with all of them in it (`upgradesThatHold`). It stays closed, but is read at once behind its heading
 * (owner, 2026-12-25): a wheel turns there and the section can't open until the answer is in and the mark has played
 * (`SummaryMark`). Nothing is ticked to buy until the player ticks it. Looking changes nothing in the deck.
 */
export function OptionalUpgrades({
  context,
  result,
  topdeck,
  analysis,
  stats,
  onBuy,
  saved,
}: {
  /** The built deck's analysis, for its cards' roles and its combos: undefined while it runs, null when it failed. */
  analysis: DeckAnalysis | null | undefined;
  /** The built deck's Deck stats, for the roles it is over target on. */
  stats: DeckStatsReport | null;
  /** The build's own request. */
  context: RecContext;
  result: BuildResult;
  /** TopDeck.gg's decks count in the play rates, so it is credited. */
  topdeck: boolean;
  onBuy: () => void;
  saved: BuySaveState;
}) {
  const reduceMotion = useReducedMotion() ?? false;
  /** Set once, by the first answer: another budget is read inside the open section, under its own placeholders. */
  const [phase, setPhase] = useState<MarkPhase>("loading");
  const ready = phase === "ready";
  const settle = (outcome: "read" | "failed") =>
    setPhase((now) => (now !== "loading" ? now : reduceMotion ? "ready" : outcome === "read" ? "closing" : "chevron"));
  const [budget, setBudget] = useState<UpgradeBudget>(DEFAULT_UPGRADE_BUDGET_USD);
  const [attempt, setAttempt] = useState(0);
  /** Answers by budget, so switching back reads nothing twice. A failure isn't kept. */
  const answers = useRef(new Map<UpgradeBudget, Promise<Answer>>());
  /** The deck with a set's swaps made, by the swaps, so a set is analyzed once. A failure isn't kept. */
  const swapped = useRef(new Map<string, Promise<Result<DeckAnalysis>>>());
  const capUsd = budget === "any" ? undefined : budget;
  const asked = upgradeContext(context, result, capUsd);
  const cardCapUsd = context.budget?.cardCapUsd;

  /** What is wrong with the deck once all of `set` is swapped in; undefined when it couldn't be read. */
  async function problemOf(set: readonly PlayedUpgrade[]): Promise<UpgradeSetProblem | null | undefined> {
    if (!analysis || !stats) return undefined;
    const out = new Set(set.map((u) => u.target.id));
    const cards = [
      ...buildEntries(result).filter((e) => !out.has(e.cardId)),
      ...set.map((u) => ({ cardId: u.card.id, quantity: 1, section: "main" as const })),
    ];
    const key = set.map((u) => `${u.target.id}>${u.card.id}`).join();
    const kept = swapped.current.get(key);
    const asked = kept ?? getApis().actions.analyzeDeck({ deck: { commanders: context.deck.commanders, cards } });
    swapped.current.set(key, asked);
    const answer = await asked;
    if (!answer.ok) {
      swapped.current.delete(key);
      return undefined;
    }
    const known = new Map([...buildCards(result), ...set.map((u) => [u.card.id, u.card] as const)]);
    const report = deckStatsReport(tallyCache(), {
      analysis: answer.data,
      entries: cards.flatMap((e) => {
        const card = known.get(e.cardId);
        return card ? [{ card, quantity: e.quantity }] : [];
      }),
      bracket: context.bracket,
      competitive: context.competitive,
    });
    if (!report) return undefined;
    return upgradeSetProblem(context.bracket, deckRead(analysis, stats), deckRead(answer.data, report));
  }

  function load(): Promise<Answer> {
    const kept = answers.current.get(budget);
    if (kept) return kept;
    const { recs } = getApis();
    const answer: Promise<Answer> = Promise.all([
      recs.add({ context: asked, limitPerCategory: ADDS_PER_TYPE }),
      recs.cut({ context: asked }),
    ]);
    answers.current.set(budget, answer);
    void answer.then(([add, cut]) => {
      if (!add.ok || !cut.ok) answers.current.delete(budget);
    });
    return answer;
  }

  return (
    <Sheet as="div" padding="bar" className="lg:border-b lg:border-seam">
      <details className="group/upgrades">
        <summary
          // Not openable yet: a press (Enter and Space included) does nothing, and it keeps its place in the Tab order.
          aria-disabled={!ready}
          aria-busy={!ready}
          onClick={(e) => {
            if (!ready) e.preventDefault();
          }}
          className={cn(
            FOCUS_RING,
            "flex min-h-11 list-none items-center justify-between gap-3 marker:content-none [&::-webkit-details-marker]:hidden",
            ready ? "cursor-pointer" : "cursor-default",
          )}
        >
          <h2 className={cn(SECTION_TITLE, "lg:group-open/upgrades:text-2xl")}>Upgrades</h2>
          <SummaryMark phase={phase} onPhase={setPhase} />
        </summary>
        {/* Read while closed, so it is there when the section opens. */}
        <div className="flex flex-col gap-3 pb-2 sm:pb-4 lg:@container">
          <p className="text-sm text-muted-foreground">
            Decks: <SourceLinks topdeck={topdeck} />
          </p>
          <div className={TABLE}>
            <div className={BUDGET}>
              <p className="text-sm font-semibold">
                <Tip content={budgetNote(capUsd !== undefined, cardCapUsd)} className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm")}>
                  Total budget
                </Tip>
              </p>
              <SegmentedControl
                label="Total budget"
                options={UPGRADE_BUDGETS.map((value) => ({ value, label: value === "any" ? "Any" : `$${value}` }))}
                value={budget}
                onChange={setBudget}
                className="w-full [&>button]:flex-1 sm:max-lg:w-fit"
              />
            </div>
            <PlayedUpgrades
              key={`${budget}-${attempt}`}
              load={load}
              problemOf={problemOf}
              onRetry={() => setAttempt((n) => n + 1)}
              // Read, but with no targets to grade it by, is a deck that couldn't be read.
              deck={analysis && stats ? { analysis, stats } : analysis === undefined ? undefined : null}
              onSettled={settle}
              totalCapUsd={capUsd}
              onBuy={onBuy}
              saved={saved}
            />
          </div>
        </div>
      </details>
    </Sheet>
  );
}

/**
 * What stands at the end of the heading: the wheel while the upgrades are read, the ring closing into its check once they
 * are in, then the chevron fading in, and "ready" when it has.
 */
type MarkPhase = "loading" | "closing" | "chevron" | "ready";
/** The ring's segments: enough to be seen filling one after another at 24 px. */
const RING_SEGMENTS = 8;
/** The closed ring's check stays this long, so it is seen before it fades. */
const CHECK_HOLD_S = 0.35;
/** The check fades out, then the chevron in, over this long each. */
const MARK_FADE_S = 0.2;

function SummaryMark({ phase, onPhase }: { phase: MarkPhase; onPhase: (phase: MarkPhase) => void }) {
  const next = useEffectEvent(onPhase);
  useEffect(() => {
    if (phase !== "closing") return;
    const timer = setTimeout(() => next("chevron"), (CLOSED_AT_S + CHECK_HOLD_S) * MS_PER_S);
    return () => clearTimeout(timer);
  }, [phase]);
  return (
    // One size for all three, so nothing beside them moves.
    <span className="grid size-6 shrink-0 place-items-center">
      {phase !== "ready" && <span className="sr-only">Looking for upgrades</span>}
      {phase === "loading" ? (
        <LoaderCircle aria-hidden className="size-5 animate-spin text-primary opacity-50 motion-reduce:animate-none" />
      ) : (
        <AnimatePresence mode="wait" initial={false}>
          {phase === "closing" ? (
            <motion.span key="ring" className="inline-flex" exit={{ opacity: 0 }} transition={{ duration: MARK_FADE_S }}>
              <ScoreRing level="ok" okCount={RING_SEGMENTS} total={RING_SEGMENTS} size="dock" closing="play" />
            </motion.span>
          ) : (
            <motion.span
              key="chevron"
              className="inline-flex"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: MARK_FADE_S }}
              onAnimationComplete={() => onPhase("ready")}
            >
              <ChevronDown aria-hidden className="size-5 text-primary transition-transform group-open/upgrades:rotate-180" />
            </motion.span>
          )}
        </AnimatePresence>
      )}
    </span>
  );
}

type Read = { status: "loading" } | { status: "error"; message: string } | { status: "done"; add: AddResult; cut: CutResult };

/** The built deck as the choice reads it: undefined while it is being read, null when that failed. */
type ReadDeck = { analysis: DeckAnalysis; stats: DeckStatsReport } | null | undefined;

/**
 * A swap's tile: one of a list to pick from, all of it its checkbox's label. A bordered box with no fill on a phone; in the
 * book (from `lg`) it lies on the page, ruled off from the one beside it, and is tinted once picked.
 */
const TILE = "flex w-full flex-col gap-3 rounded-lg border border-primary/45 p-3 sm:p-4 lg:border-transparent lg:p-3";
const TILE_PICK = cn(
  "group/swap cursor-pointer transition-[background-color,border-color,box-shadow] duration-180 ease-table max-lg:hover:border-primary lg:hover:bg-muted/40",
  // Picked: the espresso edge every selected thing wears, or in the book the page's recessed paper under the ticked box.
  "max-lg:has-checked:border-primary max-lg:has-checked:ring-2 max-lg:has-checked:ring-primary max-lg:has-checked:ring-inset lg:has-checked:bg-muted/70",
  // The box's own focus mark, drawn round all it picks.
  "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-primary",
);
/** The swaps' room, whose width their tiles divide: under the bar from `lg`. */
const SWAPS = "@container min-w-0 lg:col-span-full lg:border-t lg:border-seam lg:pt-4";
/**
 * Two across from `sm`, a short last row in the middle of the table; in the book three across once its page has the room,
 * four then two and two (in one row their names take three lines). Below `lg` a control reached by keyboard scrolls
 * clear of the bar at the foot (`PICKED_BAR`).
 */
const TILES = cn(
  "mx-auto flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:justify-center sm:gap-4 max-lg:[&_:is(input,button)]:scroll-mb-48",
  "sm:max-lg:*:w-[calc((100cqw-1rem)/2)] lg:gap-x-0 lg:*:w-[50cqw] lg:*:border-seam lg:*:px-1 lg:@max-[48rem]:*:even:border-l",
  "lg:@[48rem]:*:w-[calc(100cqw/3)] lg:@[48rem]:*:not-[:nth-child(3n+1)]:border-l",
  "lg:@[48rem]:has-[li:nth-child(4):last-child]:max-w-[calc(200cqw/3)] lg:@[48rem]:has-[li:nth-child(4):last-child]:*:nth-[3]:border-l-0",
);
/** The foot of a tile: the pick on the left, what the card costs on the right. */
const TILE_FOOT = "mt-auto flex min-h-10 items-center justify-between gap-3 border-t border-seam pt-3";
/**
 * From `lg` one bar over the swaps, as over an inventory: the budget, what is picked against it, and Buy at its end; on a
 * narrower page the budget has a line of its own over the other two.
 */
const TABLE = cn(
  "flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)]",
  "lg:@[48rem]:grid-cols-[14rem_minmax(0,1fr)] lg:@[48rem]:grid-rows-[minmax(6rem,auto)_auto] lg:@[48rem]:gap-x-6",
);
const BUDGET = "flex flex-col gap-1";
/** Beside the budget, on its controls' line (under its label's height). The bar keeps its height with or without Buy. */
const RECEIPT = "max-lg:contents lg:row-start-2 lg:@[48rem]:col-start-2 lg:@[48rem]:row-start-1 lg:@[48rem]:pt-6";
/**
 * Below `lg` what is picked, its total and Buy stay at the foot of the window while the swaps scroll by, so a pick is
 * seen to count. Its height holds through each check.
 */
const PICKED_BAR = cn(
  "flex flex-col gap-3 max-lg:sticky max-lg:min-h-32 max-lg:bottom-(--deck-stats-dock,0px) max-lg:z-20 max-lg:-mx-4 max-lg:border-t max-lg:border-seam max-lg:px-4 max-lg:pt-3",
  "max-lg:paper-ground max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:max-lg:-mx-6 sm:max-lg:px-6",
  // The total and Buy on the budget's line, the note about Buy under it, as under every Buy.
  "lg:grid lg:grid-cols-[minmax(0,1fr)_17.5rem] lg:items-center lg:gap-x-4 lg:gap-y-1 lg:*:only:col-span-2 lg:*:last:not-first:col-start-2 lg:*:last:not-first:mt-0",
);

/** What the budget counts, behind its heading. */
const budgetNote = (capped: boolean, cardCapUsd: number | undefined) =>
  `For all the swaps together, before shipping and tax.${capped ? " Chosen by TCGplayer's estimates; your store's total can differ." : ""}${cardCapUsd ? ` Up to ${formatUsd(cardCapUsd)} a card.` : ""}`;

/** Said when the deck couldn't be read, so nothing can be checked against its roles and combos. */
const DECK_UNREAD = "Couldn't check the deck for upgrades. Try again in a moment.";

/** A deck as the set check reads it. */
const deckRead = (analysis: DeckAnalysis, stats: DeckStatsReport): UpgradeDeck => ({
  estimatedBracket: analysis.estimatedBracket,
  combos: analysis.combos,
  roles: stats.stats.filter((line) => line.group === "roles"),
});

/** What a ticked mix would do to the deck, when it can't be bought as it is. */
const MIX_PROBLEM: Record<UpgradeSetProblem, string> = {
  bracket: "These swaps on their own would take the deck above its bracket.",
  combo: "These swaps on their own would complete a combo above the deck's bracket.",
  role: "These swaps on their own would leave the deck short on a role.",
};

/** Why nothing is recommended, in one plain line. */
function noneReason(tooFewDecks: boolean, qualified: number, totalCapUsd: number | undefined): string {
  if (tooFewDecks) return "Not enough decks with this commander to suggest upgrades yet.";
  if (qualified > 0) {
    return totalCapUsd === undefined
      ? "The cards that qualified would not keep the deck in its bracket or its roles."
      : `Nothing worth adding fits within ${formatUsd(totalCapUsd)} in total and keeps the deck as sound.`;
  }
  return "Decks with this commander don't run anything you don't own much more often than a card it could replace.";
}

/** The upgrades for one total, read when it appears: give it a new `key` for another. */
function PlayedUpgrades({
  load,
  problemOf,
  onRetry,
  deck,
  onSettled,
  totalCapUsd,
  onBuy,
  saved,
}: {
  load: () => Promise<Answer>;
  problemOf: (set: readonly PlayedUpgrade[]) => Promise<UpgradeSetProblem | null | undefined>;
  /** Remounts the panel, which reads again whatever failed. */
  onRetry: () => void;
  deck: ReadDeck;
  /** Called once there is something to open: the upgrades, that there are none, or what went wrong. */
  onSettled: (outcome: "read" | "failed") => void;
  totalCapUsd: number | undefined;
  onBuy: () => void;
  saved: BuySaveState;
}) {
  const [read, setRead] = useState<Read>({ status: "loading" });
  const capped = totalCapUsd !== undefined;
  useEffect(() => {
    let live = true;
    void load().then(([add, cut]) => {
      if (!live) return;
      if (!add.ok) setRead({ status: "error", message: add.error.message });
      else if (!cut.ok) setRead({ status: "error", message: cut.error.message });
      else setRead({ status: "done", add: add.data, cut: cut.data });
    });
    return () => {
      live = false;
    };
    // Once per mount: the deck it was read for is the one on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Which cut cards are mass removal: read only for the cuts.
  const cutIds = useMemo(() => (read.status === "done" ? read.cut.suggestions.map((s) => s.card.id) : []), [read]);
  const { tagsOf, error: tagsError } = useCardTagsRequest(cutIds);
  const chosen = useMemo(() => {
    if (read.status !== "done" || !deck) return null;
    const keep = keptCards(deck.analysis.combos, read.cut.suggestions, tagsOf, deck.analysis.cardRoles);
    if (!keep) return null;
    return playedUpgrades({
      incoming: read.add.groups.flatMap((group) => group.suggestions).filter((s) => s.owned === null),
      cuts: read.cut.suggestions,
      deckRoles: deck.analysis.cardRoles,
      surplus: roleSurplus(deck.stats.stats),
      keep,
      totalUsd: totalCapUsd,
      limit: DEFAULT_UPGRADES_LIMIT,
    });
  }, [read, deck, totalCapUsd, tagsOf]);
  // The set chosen is only shown once the deck holds up with all of it swapped in.
  const chosenKey = chosen ? chosen.upgrades.map((u) => `${u.target.id}>${u.card.id}`).join() : null;
  const [checked, setChecked] = useState<{ key: string; upgrades: PlayedUpgrade[] | null } | null>(null);
  useEffect(() => {
    if (chosenKey === null || !chosen) return;
    let live = true;
    void upgradesThatHold(chosen.upgrades, problemOf).then((upgrades) => {
      if (live) setChecked({ key: chosenKey, upgrades });
    });
    return () => {
      live = false;
    };
    // By the pairs chosen: a new tag lookup that chooses the same ones checks nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKey]);
  const held = checked && checked.key === chosenKey ? checked.upgrades : undefined;
  const upgrades = useMemo(() => held ?? [], [held]);
  const offered = useMemo(() => upgrades.map((u) => u.card), [upgrades]);
  // The tiles are priced where Buy opens for all of them, and Buy stays there whatever is ticked.
  const offeredLines = useMemo(() => buyLinesOf(offered), [offered]);
  const { store } = useCartStore(offeredLines);
  // The section is closed while it is read, and a closed section loads no lazy image.
  usePreloadCardImages(upgrades.flatMap((u) => [u.target, u.card]));
  /** The incoming cards the player has ticked to buy: none until they do. */
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const picked = useMemo(() => upgrades.filter((u) => ticked.has(u.card.id)), [upgrades, ticked]);
  const cards = useMemo(() => picked.map((u) => u.card), [picked]);
  // The whole set holding doesn't say that a part of it does, so what is ticked is checked too before it can be bought.
  // The deck for a mix already checked (the whole set among them) is kept, so ticking back and forth reads nothing twice.
  const pickedKey = picked.map((u) => `${u.target.id}>${u.card.id}`).join();
  const [pickedCheck, setPickedCheck] = useState<{ key: string; problem: UpgradeSetProblem | null | undefined } | null>(null);
  useEffect(() => {
    if (picked.length === 0) return;
    let live = true;
    void problemOf(picked).then((problem) => {
      if (live) setPickedCheck({ key: pickedKey, problem });
    });
    return () => {
      live = false;
    };
    // By the pairs ticked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedKey]);
  const pickedRead = pickedCheck !== null && pickedCheck.key === pickedKey;
  const tick = (cardId: number, on: boolean) =>
    setTicked((before) => {
      const next = new Set(before);
      if (on) next.add(cardId);
      else next.delete(cardId);
      return next;
    });

  // A deck that couldn't be read, its sweepers included, is never one with nothing to keep.
  const unread = read.status === "done" && (deck === null || tagsError !== null || held === null);
  const outcome = read.status === "error" || unread ? "failed" : read.status === "done" && chosen && held !== undefined ? "read" : null;
  const settled = useEffectEvent(onSettled);
  useEffect(() => {
    if (outcome) settled(outcome);
  }, [outcome]);
  if (read.status === "error" || unread) {
    return (
      <div className="flex flex-col items-start gap-2">
        <ErrorText>{read.status === "error" ? read.message : DECK_UNREAD}</ErrorText>
        <Button type="button" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  if (read.status !== "done" || !chosen || held === undefined) {
    return <UpgradesLoading />;
  }
  if (upgrades.length === 0) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <span className="block font-semibold text-foreground">No purchases recommended.</span>
        {noneReason(read.add.confidence === "none", chosen.qualified, totalCapUsd)}
      </p>
    );
  }
  return (
    <BuyStore value={store}>
      <section aria-label="Swaps" className="contents">
        <div className={SWAPS}>
          <ul aria-label="Upgrades" className={TILES}>
            {upgrades.map((u) => {
              const picked = ticked.has(u.card.id);
              const boxId = `upgrade-${u.card.id}`;
              return (
                <li key={u.card.id} className="flex">
                  {/* Named by id: a label's first control is otherwise its own, and that is the first card's magnifier. */}
                  <label htmlFor={boxId} className={cn(TILE, TILE_PICK)}>
                    <SwapPair outgoing={{ card: u.target, evidence: u.targetEvidence }} incoming={{ card: u.card, evidence: u.evidence }} />
                    <span className={TILE_FOOT}>
                      <span className="flex items-center gap-2 font-semibold text-primary">
                        <input
                          id={boxId}
                          type="checkbox"
                          aria-label={`${displayName(u.target)} out, ${displayName(u.card)} in`}
                          checked={picked}
                          onChange={(e) => tick(u.card.id, e.target.checked)}
                          className="size-5 shrink-0 accent-(--primary) outline-none"
                        />
                        {picked ? "Picked" : "Pick this swap"}
                      </span>
                      <PriceTag price={u.card.price} cardId={u.card.id} interactive={false} className="text-lg" />
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
        <div className={RECEIPT}>
          {cards.length === 0 ? (
            <p className="flex h-12 items-center gap-2 text-sm text-muted-foreground max-lg:hidden">
              <span className="font-mono text-xl text-foreground">{formatUsd(0)}</span>
              {capped && `of $${totalCapUsd}`}
            </p>
          ) : (
            <div className={PICKED_BAR}>
              {!pickedRead ? (
                <p role="status" className="text-sm text-muted-foreground">
                  Checking the deck with these cards…
                </p>
              ) : pickedCheck.problem === undefined ? (
                <ErrorText>{DECK_UNREAD}</ErrorText>
              ) : pickedCheck.problem !== null ? (
                <p role="status" className="text-sm">
                  {MIX_PROBLEM[pickedCheck.problem]} Pick a different mix.
                </p>
              ) : (
                <UpgradeCart cards={cards} placement="builtPageUpgrades" onBuy={onBuy} saved={saved} budgetUsd={totalCapUsd} />
              )}
            </div>
          )}
        </div>
      </section>
    </BuyStore>
  );
}

/** The upgrades while they are looked for: their tiles, the cards face down until they are known. */
function UpgradesLoading() {
  return (
    <div role="status" aria-label="Looking for upgrades" className={SWAPS}>
      <ul aria-hidden className={TILES}>
        {Array.from({ length: DEFAULT_UPGRADES_LIMIT }, (_, i) => (
          <li key={i} className="flex">
            <div className={TILE}>
              <SwapPairLoading />
              <span className={TILE_FOOT}>
                <Skeleton className="h-5 w-2/5" />
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
