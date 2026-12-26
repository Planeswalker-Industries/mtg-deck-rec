"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import type { CardId, CardSummary, CorpusEvidence, DeckAnalysis, DeckInput, RecContext, Result, StatChoices } from "@mtg/core/contract";
import {
  deckBeforeUpgrades,
  isSweeper,
  deckKey,
  finishedReport,
  roundAddedIds,
  tallyCache,
  upgradeSwaps,
  type DeckStatsReport,
  type JourneyAction,
  type JourneyState,
  type JourneySwap,
} from "@mtg/core/journey";
import {
  DEFAULT_UPGRADES_LIMIT,
  everyPickHolds,
  roleSurplus,
  straightUpgrades,
  upgradeSetProblem,
  upgradesThatHold,
  type PlayedUpgrade,
  type StraightUpgradesResult,
  type UpgradeDeck,
  type UpgradePair,
  type UpgradeSetProblem,
  type UpgradeTarget,
} from "@mtg/core/shop";
import { PriceTag } from "@/components/cards/buy-price";
import { SourceLinks } from "@/components/cards/deck-sources";
import { SwapPair, SwapPairLoading } from "@/components/cards/swap-pair";
import type { ShoppingCart } from "@/components/decks/use-shopping-cart";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tip";
import { getApis } from "@/lib/api/client";
import { useCardTagsRequest } from "@/lib/card-tags";
import { displayName } from "@/lib/cards";
import { FOCUS_RING, PHONE_HIT_AREA, SECTION_TITLE, TIP_TEXT } from "@/lib/constants";
import { formatUsd } from "@/lib/format";
import { deckStatsReport } from "../deck-stats/use-deck-stats";
import { upgradeContext } from "./upgrade-context";
import type { DeckJourney } from "./use-deck-journey";

/** The totals a player can hold all the upgrades to; "any" holds them to none. */
const UPGRADE_BUDGETS = [5, 10, 25, "any"] as const;
type UpgradeBudget = (typeof UPGRADE_BUDGETS)[number];
/** A first guess at the total a player with a finished deck would spend, to be tested. */
const DEFAULT_UPGRADE_BUDGET_USD: UpgradeBudget = 10;

/** The weaker cards with their replacements, and whether there are decks enough with this commander to go by. */
type Answer = { ok: true; targets: UpgradeTarget[]; tooFewDecks: boolean } | { ok: false; message: string };
/** A deck read for the checks; null when that failed. */
type ReadDeck = { analysis: DeckAnalysis; stats: DeckStatsReport } | null;

/** One swap on offer. The play rates are missing only for a pick whose cards the lists no longer name. */
interface Offer {
  card: CardSummary;
  target: CardSummary;
  evidence: CorpusEvidence | null;
  targetEvidence: CorpusEvidence | null;
}

const pairKey = (pair: UpgradePair) => `${pair.target.id}>${pair.card.id}`;
const pairOf = (swap: JourneySwap): UpgradePair => ({ card: swap.replacement, target: swap.target });

/** Cards the player took out or passed on this round: never offered back. */
const turnedDown = (state: JourneyState): CardId[] => [
  ...new Set([
    ...state.declinedAdds,
    ...state.declinedSwaps.map((d) => d.replacementId),
    ...state.cuts.map((c) => c.id),
    ...state.fixes.map((f) => f.out.id),
    ...state.swaps.filter((s) => !s.upgrade).map((s) => s.target.id),
  ]),
];

/** The round Upgrades picks into: Finish's own, or the one taken from the built deck behind its page. */
export interface UpgradeRound {
  /** What Upgrades reads of the round's journey, and where its picks go. */
  journey: Pick<DeckJourney, "cards" | "overBracketAdds"> & { dispatch: (...actions: JourneyAction[]) => void };
  state: JourneyState;
  /** The analysis of the deck the round started from: read again only once the round changed the deck. */
  analysis: DeckAnalysis;
  /** The round's settings; its deck is replaced by the one the upgrades are for. */
  context: RecContext;
  /** The player's choices for Deck stats lines: an ignored line lowers no score. */
  choices: StatChoices;
}

/** Looks already made, kept while the panel is closed: opening it again reads nothing twice. */
interface Reads {
  /** Answers by deck, so another budget reads nothing again. A failure isn't kept. */
  answers: Map<string, Promise<Answer>>;
  /** Decks read for the checks, so a set is analyzed once. A failure isn't kept. */
  decks: Map<string, Promise<ReadDeck>>;
  /** The Deck stats tally the swaps are graded on. */
  grades: ReturnType<typeof tallyCache>;
}

const NO_PICKS: readonly JourneySwap[] = [];

/**
 * The offer of upgrades, on Finish (the round's last decision, under "Deck Complete!" and before the cart) and on a deck
 * built from a collection: cards the player doesn't own, each beside a card of the deck whose job it does in more of
 * this commander's decks (`straightUpgrades`, over the replacements Swap finds for the deck's weakest cards), the set
 * checked against the deck with all of them in it (`upgradesThatHold`). None is offered that would lower the score
 * Finish shows, whatever else is picked (`everyPickHolds`). They are found for the deck as every other step left it, so
 * picking one changes neither the rest nor their order.
 *
 * A pick is a swap of the round, so both places show one list: the card goes in for the one beside it, onto the cart and
 * its total, and Review, Swap, Finish, Save and Buy all have it, Undo included. Unticking takes it back. Nothing is read
 * while it is closed: Finish's is closed until the player asks, the built page's open until they close it, and face down
 * while its round (`round` null) is on the way (`useUpgradeRound`).
 */
export function Upgrades({
  round,
  topdeck,
  cart,
  open,
  onOpenChange,
  id,
  onRetryRound = null,
  onLeft,
  foot,
}: {
  /** Null while the round is being taken from the built deck. */
  round: UpgradeRound | null;
  /** TopDeck.gg's decks count in the play rates, so it is credited. */
  topdeck: boolean;
  /** The cart a pick joins: its store prices the tiles. */
  cart: ShoppingCart;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  id?: string;
  /** Set when the round couldn't be taken: the panel says so, with another try. */
  onRetryRound?: (() => void) | null;
  /** Whether an upgrade is still on offer: one not picked, at this total or a higher one. */
  onLeft?: (left: boolean) => void;
  /** Under the list once something is picked, open or closed: the built page's Buy and Save. */
  foot?: (picked: readonly JourneySwap[], totalCapUsd: number | undefined) => ReactNode;
}) {
  const [budget, setBudget] = useState<UpgradeBudget>(DEFAULT_UPGRADE_BUDGET_USD);
  const [reads] = useState<Reads>(() => ({ answers: new Map(), decks: new Map(), grades: tallyCache() }));
  const capUsd = budget === "any" ? undefined : budget;
  const state = round?.state;
  const picked = useMemo(() => (state ? upgradeSwaps(state) : NO_PICKS), [state]);

  return (
    <Sheet as="div" id={id} padding="compact" inset className="scroll-mt-4 xl:col-start-1">
      <details open={open} onToggle={(e) => onOpenChange(e.currentTarget.open)} className="group/upgrades">
        <summary
          className={`${FOCUS_RING} flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 marker:content-none [&::-webkit-details-marker]:hidden`}
        >
          <h3 className={SECTION_TITLE}>Upgrades</h3>
          <ChevronDown aria-hidden className="size-5 shrink-0 text-primary transition-transform group-open/upgrades:rotate-180" />
        </summary>
        {open && (
          <div className="mt-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div className="flex w-full flex-col gap-1 sm:w-fit">
              <p className="text-sm font-semibold">
                <Tip
                  content={budgetNote(capUsd !== undefined, round?.context.budget?.cardCapUsd)}
                  className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm")}
                >
                  Total budget
                </Tip>
              </p>
              <SegmentedControl
                label="Total budget"
                options={UPGRADE_BUDGETS.map((value) => ({ value, label: value === "any" ? "Any" : `$${value}` }))}
                value={budget}
                onChange={setBudget}
                className="w-full [&>button]:flex-1 sm:w-fit"
              />
            </div>
            <p className="text-sm text-muted-foreground">
              Decks: <SourceLinks topdeck={topdeck} />
            </p>
          </div>
        )}
        {open && (
          <KeepRoom className="mt-4">
            <div className="@container flex flex-col gap-4">
              {round ? (
                <UpgradePicks {...round} reads={reads} budget={budget} cart={cart} onLeft={onLeft} />
              ) : onRetryRound ? (
                <Unread message={DECK_UNREAD} onRetry={onRetryRound} />
              ) : (
                <UpgradesLoading />
              )}
            </div>
          </KeepRoom>
        )}
      </details>
      {foot && picked.length > 0 && foot(picked, capUsd)}
    </Sheet>
  );
}

/**
 * Keeps the room its tallest content took for as long as giving it up would move something the player is looking at: the
 * face-down tiles' room, when fewer cards than tiles come back. It lets go once nothing under it is in the window.
 */
function KeepRoom({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const room = ref.current;
    const content = room?.firstElementChild;
    if (!room || !(content instanceof HTMLElement)) return;
    let held = 0;
    function settle() {
      const height = content instanceof HTMLElement ? content.offsetHeight : 0;
      if (!room || height === held) return;
      const { bottom } = room.getBoundingClientRect();
      const above = bottom <= 0;
      // Smaller, with what is under it in the window: the room stays.
      if (height < held && !above && bottom < window.innerHeight) return;
      const given = held - height;
      held = height;
      room.style.minHeight = `${height}px`;
      // Above the window the browser holds the page still by itself where it anchors the scroll; Safari doesn't.
      if (above && given > 0 && !CSS.supports("overflow-anchor: auto")) window.scrollBy(0, -given);
    }
    // Another width is another layout: its own room.
    function anew() {
      held = 0;
      if (room) room.style.minHeight = "";
      settle();
    }
    // Told after layout and before paint, so content that shrank is never drawn without its room.
    const resized = new ResizeObserver(settle);
    resized.observe(content);
    let width = window.innerWidth;
    function onResize() {
      if (window.innerWidth !== width) anew();
      width = window.innerWidth;
    }
    window.addEventListener("scroll", settle, { passive: true });
    window.addEventListener("resize", onResize);
    settle();
    return () => {
      resized.disconnect();
      window.removeEventListener("scroll", settle);
      window.removeEventListener("resize", onResize);
    };
  }, []);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

/** A look that failed, said with another try. */
function Unread({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <ErrorText>{message}</ErrorText>
      <Button type="button" variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

/** The list for one round: its reads, the checks over each set and what a tick does. */
function UpgradePicks({
  journey,
  state,
  analysis,
  context,
  choices,
  reads,
  budget,
  cart,
  onLeft,
}: UpgradeRound & { reads: Reads; budget: UpgradeBudget; cart: ShoppingCart; onLeft: ((left: boolean) => void) | undefined }) {
  const [attempt, setAttempt] = useState(0);
  const base = useMemo(() => deckBeforeUpgrades(state), [state]);
  const baseKey = deckKey(base);
  const capUsd = budget === "any" ? undefined : budget;

  function readDeck(deck: DeckInput, incoming: readonly CardSummary[]): Promise<ReadDeck> {
    const key = deckKey(deck);
    const kept = reads.decks.get(key);
    if (kept) return kept;
    const known = new Map([...journey.cards, ...incoming.map((card) => [card.id, card] as const)]);
    const asked: Promise<Result<DeckAnalysis>> =
      key === deckKey(analysis.deck) ? Promise.resolve({ ok: true, data: analysis }) : getApis().actions.analyzeDeck({ deck });
    const read = asked.then((answer): ReadDeck => {
      const stats = answer.ok
        ? deckStatsReport(tallyCache(), {
            analysis: answer.data,
            entries: deck.cards.flatMap((e) => {
              const card = e.section === "main" ? known.get(e.cardId) : undefined;
              return card ? [{ card, quantity: e.quantity }] : [];
            }),
            bracket: context.bracket,
            competitive: context.competitive,
          })
        : null;
      if (answer.ok && stats) return { analysis: answer.data, stats };
      reads.decks.delete(key);
      return null;
    });
    reads.decks.set(key, read);
    return read;
  }

  /**
   * The Deck stats lines off with `mix` swapped in, graded as Finish grades the deck on screen, from the round's own
   * analysis; 0 for a deck with no targets, which has no score to lower.
   */
  function offWith(mix: readonly UpgradePair[]): number {
    const out = new Set(mix.map((u) => u.target.id));
    const report = deckStatsReport(reads.grades, {
      analysis,
      entries: [
        ...base.cards.flatMap((e) => {
          const card = e.section === "main" && !out.has(e.cardId) ? journey.cards.get(e.cardId) : undefined;
          return card ? [{ card, quantity: e.quantity }] : [];
        }),
        ...mix.map(({ card }) => ({ card, quantity: 1 })),
      ],
      bracket: context.bracket,
      competitive: context.competitive,
      overBracketAdds: journey.overBracketAdds,
      choices,
    });
    if (!report) return 0;
    const { okCount, total } = finishedReport(report);
    return total - okCount;
  }

  /** What is wrong with the deck once all of `set` is swapped in; undefined when it couldn't be read. */
  async function problemOf(set: readonly UpgradePair[]): Promise<UpgradeSetProblem | null | undefined> {
    if (!everyPickHolds(set, offWith)) return "score";
    const out = new Set(set.map((u) => u.target.id));
    const swapped: DeckInput = {
      commanders: base.commanders,
      cards: [
        ...base.cards.filter((e) => e.section !== "main" || !out.has(e.cardId)),
        ...set.map((u) => ({ cardId: u.card.id, quantity: 1, section: "main" as const })),
      ],
    };
    const cards = set.map((u) => u.card);
    const [before, after] = await Promise.all([readDeck(base, []), readDeck(swapped, cards)]);
    return before && after ? upgradeSetProblem(context.bracket, deckRead(before), deckRead(after)) : undefined;
  }

  function load(): Promise<Answer> {
    const kept = reads.answers.get(baseKey);
    if (kept) return kept;
    const answer = readTargets(upgradeContext(context, base));
    reads.answers.set(baseKey, answer);
    void answer.then((read) => {
      if (!read.ok) reads.answers.delete(baseKey);
    });
    return answer;
  }

  return (
    <UpgradeOffers
      key={`${baseKey}|${budget}|${attempt}`}
      state={state}
      load={load}
      readBase={() => readDeck(base, [])}
      problemOf={problemOf}
      holds={(pair) => everyPickHolds([pair], offWith)}
      onRetry={() => setAttempt((n) => n + 1)}
      onLeft={onLeft}
      totalCapUsd={capUsd}
      store={cart.store}
      onPick={({ target, card }, on) => {
        if (!on) return journey.dispatch({ type: "unswap", targetId: target.id });
        journey.dispatch({ type: "swap", target, replacement: card, upgrade: true });
        // Picked again after its line was taken off the cart: it is to be bought after all.
        cart.restore(card.id);
      }}
    />
  );
}

/** The deck's weakest nonland cards, each with the cards that would do its job in more decks: one request for them all. */
async function readTargets(context: RecContext): Promise<Answer> {
  const answer = await getApis().recs.swaps({ context, purpose: "upgrades" });
  if (!answer.ok) return { ok: false, message: answer.error.message };
  return { ok: true, targets: answer.data.pairs, tooFewDecks: answer.data.confidence === "none" };
}

type Read =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "done"; targets: UpgradeTarget[]; tooFewDecks: boolean; deck: NonNullable<ReadDeck> };

/**
 * As many across as the sheet has room for, each pair's cards large enough to know by their art. A control reached by
 * keyboard scrolls clear of the docked Deck stats bar.
 */
const TILES = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3 sm:gap-4 max-lg:[&_:is(input,button)]:scroll-mb-24";
/** A swap's tile: a bordered box with no fill, all of it its checkbox's label. */
const TILE = "flex w-full flex-col gap-3 rounded-lg border border-primary/45 p-3 sm:p-4";
const TILE_PICK = cn(
  "group/swap cursor-pointer transition-[border-color,box-shadow] duration-180 ease-table hover:border-primary",
  // Picked: the espresso edge every selected thing wears.
  "has-checked:border-primary has-checked:ring-2 has-checked:ring-primary has-checked:ring-inset",
  // The box's own focus mark, drawn round all it picks.
  "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-primary",
);
/** The foot of a tile: the pick on the left, what the card costs on the right. */
const TILE_FOOT = "mt-auto flex min-h-10 items-center justify-between gap-3 border-t border-seam pt-3";

/** What the budget counts, behind its heading. */
const budgetNote = (capped: boolean, cardCapUsd: number | undefined) =>
  `For all the swaps together, ${capped ? "by TCGplayer's estimates " : ""}before shipping and tax.${cardCapUsd ? ` Up to ${formatUsd(cardCapUsd)} a card.` : ""}`;

/** Said when the deck couldn't be read, so nothing can be checked against its roles and combos. */
const DECK_UNREAD = "Couldn't check the deck for upgrades. Try again in a moment.";

/** A deck as the set check reads it. */
const deckRead = ({ analysis, stats }: NonNullable<ReadDeck>): UpgradeDeck => ({
  estimatedBracket: analysis.estimatedBracket,
  combos: analysis.combos,
  roles: stats.stats.filter((line) => line.group === "roles"),
});

/** What the picked mix does to the deck, where the whole set would have held. */
const MIX_PROBLEM: Record<UpgradeSetProblem, string> = {
  bracket: "These swaps on their own take the deck above its bracket.",
  combo: "These swaps on their own complete a combo above the deck's bracket.",
  role: "These swaps on their own leave the deck short on a role.",
  score: "These swaps on their own lower the deck's score.",
};

/** Why nothing is recommended, in one plain line. */
function noneReason(
  tooFewDecks: boolean,
  { upgrades, overTotal, lowered }: StraightUpgradesResult,
  totalCapUsd: number | undefined,
): string {
  if (tooFewDecks) return "Not enough decks with this commander to suggest upgrades yet.";
  if (upgrades.length > 0 || lowered > 0) return "The cards that qualified would not keep the deck as sound.";
  if (overTotal > 0 && totalCapUsd !== undefined) return `Nothing worth adding fits within ${formatUsd(totalCapUsd)} in total.`;
  return "Nothing you don't own does the same job as a card here in many more decks with this commander.";
}

/** The upgrades for one deck and one total, read when it appears: give it a new `key` for another. */
function UpgradeOffers({
  state,
  load,
  readBase,
  problemOf,
  holds,
  onRetry,
  onLeft,
  totalCapUsd,
  store,
  onPick,
}: {
  state: JourneyState;
  load: () => Promise<Answer>;
  /** The deck without its picked upgrades. */
  readBase: () => Promise<ReadDeck>;
  problemOf: (set: readonly UpgradePair[]) => Promise<UpgradeSetProblem | null | undefined>;
  /** Whether one swap leaves the score where it is or better. */
  holds: (pair: UpgradePair) => boolean;
  /** Remounts the panel, which reads again whatever failed. */
  onRetry: () => void;
  onLeft: ((left: boolean) => void) | undefined;
  totalCapUsd: number | undefined;
  /** The store the cart's Buy opens on. */
  store: ShoppingCart["store"];
  onPick: (pair: UpgradePair, on: boolean) => void;
}) {
  const [read, setRead] = useState<Read>({ status: "loading" });
  /**
   * The upgrades already in the deck as the panel opened (another budget, back on Finish, a reload): they lead the
   * offer and count toward the total. Held from then, so a tick never moves a tile.
   */
  const [held] = useState<readonly UpgradePair[]>(() => upgradeSwaps(state).map(pairOf));
  /** Cards the round put in were the player's choice just now, so none is offered to go out. */
  const [chosenThisRound] = useState(() => roundAddedIds({ ...state, swaps: state.swaps.filter((s) => !s.upgrade) }));
  useEffect(() => {
    let live = true;
    void Promise.all([load(), readBase()]).then(([answer, deck]) => {
      if (!live) return;
      if (!answer.ok) setRead({ status: "error", message: answer.message });
      else if (!deck) setRead({ status: "error", message: DECK_UNREAD });
      else setRead({ status: "done", targets: answer.targets, tooFewDecks: answer.tooFewDecks, deck });
    });
    return () => {
      live = false;
    };
    // Once per mount: the key names the deck and the budget it was read for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Which of the weaker cards are mass removal: read only once the section is open.
  const cutIds = useMemo(() => (read.status === "done" ? read.targets.map((t) => t.cut.card.id) : []), [read]);
  const { tagsOf, error: tagsError } = useCardTagsRequest(cutIds);
  const chosen = useMemo(() => {
    if (read.status !== "done") return null;
    const { analysis, stats } = read.deck;
    // Until every card's tags are in, one could be mass removal without saying so.
    if (cutIds.some((id) => tagsOf(id) === undefined)) return null;
    const spent = held.reduce((usd, u) => usd + (u.card.price?.usd ?? 0), 0);
    return straightUpgrades({
      targets: read.targets,
      deckRoles: analysis.cardRoles,
      surplus: roleSurplus(stats.stats),
      keep: new Set([...analysis.combos.flatMap((c) => c.pieceIds), ...chosenThisRound, ...held.map((u) => u.target.id)]),
      leaveOut: new Set([...turnedDown(state), ...held.map((u) => u.card.id)]),
      sweeper: (id) => isSweeper(tagsOf(id as CardId)),
      holds,
      totalUsd: totalCapUsd === undefined ? undefined : Math.max(0, totalCapUsd - spent),
      limit: Math.max(0, DEFAULT_UPGRADES_LIMIT - held.length),
    });
    // `holds` grades the deck the key names, and what was turned down is that deck's too: picks change neither.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, cutIds, totalCapUsd, tagsOf, held, chosenThisRound]);
  // The set chosen is only shown once the deck holds up with all of it swapped in, beside what is already picked.
  const chosenKey = chosen ? chosen.upgrades.map(pairKey).join() : null;
  const [checked, setChecked] = useState<{ key: string; upgrades: PlayedUpgrade[] | null } | null>(null);
  useEffect(() => {
    if (chosenKey === null || !chosen) return;
    let live = true;
    void upgradesThatHold(chosen.upgrades, (set) => problemOf([...held, ...set])).then((upgrades) => {
      if (live) setChecked({ key: chosenKey, upgrades });
    });
    return () => {
      live = false;
    };
    // By the pairs chosen: a new tag lookup that chooses the same ones checks nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKey]);
  const holding = checked && checked.key === chosenKey ? checked.upgrades : undefined;
  const offers = useMemo((): Offer[] => {
    if (read.status !== "done" || !holding) return [];
    const replacements = read.targets.flatMap((t) => t.replacements);
    return [
      ...held.map((u) => ({
        ...u,
        evidence: replacements.find((s) => s.card.id === u.card.id)?.corpus ?? null,
        targetEvidence: read.targets.find((t) => t.cut.card.id === u.target.id)?.cut.corpus ?? null,
      })),
      ...holding,
    ];
  }, [read, holding, held]);
  // What is picked is the round's own state, so Undo unticks a tile.
  const picked = useMemo(() => upgradeSwaps(state).map(pairOf), [state]);
  const pickedKeys = new Set(picked.map(pairKey));
  // One that only cost too much for this total is still on offer: another total would show it.
  const left = holding === undefined ? undefined : offers.some((u) => !pickedKeys.has(pairKey(u))) || (chosen?.overTotal ?? 0) > 0;
  useEffect(() => {
    if (left !== undefined) onLeft?.(left);
    // By the answer; the callback is new with every render of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);
  // The whole set holding doesn't say that a part of it does, so the mix in the deck is checked too. The deck for a mix
  // already checked (the whole set among them) is kept, so ticking back and forth reads nothing twice.
  const pickedKey = picked.map(pairKey).join();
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
    // By the pairs picked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedKey]);
  const mix = picked.length > 0 && pickedCheck?.key === pickedKey ? pickedCheck : null;

  // A deck that couldn't be read, its sweepers included, is never one with nothing to keep.
  const unread = read.status === "done" && (tagsError !== null || holding === null);
  if (read.status === "error" || unread) {
    return <Unread message={read.status === "error" ? read.message : DECK_UNREAD} onRetry={onRetry} />;
  }
  if (read.status !== "done" || !chosen || holding === undefined) return <UpgradesLoading />;
  if (offers.length === 0) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <span className="block font-semibold text-foreground">No purchases recommended.</span>
        {noneReason(read.tooFewDecks, chosen, totalCapUsd)}
      </p>
    );
  }
  return (
    <section aria-label="Swaps" className="flex flex-col gap-3">
      <ul aria-label="Upgrades" className={TILES}>
        {offers.map((u) => {
          const isPicked = pickedKeys.has(pairKey(u));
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
                      checked={isPicked}
                      onChange={(e) => onPick(u, e.target.checked)}
                      className="size-5 shrink-0 accent-(--primary) outline-none"
                    />
                    {isPicked ? "Picked" : "Pick this swap"}
                  </span>
                  {/* Priced where the cart's Buy opens, as its line in the cart is. */}
                  <PriceTag price={u.card.price} cardId={u.card.id} store={store} interactive={false} className="text-lg" />
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {/* Under the tiles, so a check coming in never moves one. */}
      {mix?.problem && (
        <Alert variant="warning">
          <AlertDescription>{MIX_PROBLEM[mix.problem]} Pick a different mix.</AlertDescription>
        </Alert>
      )}
      {mix && mix.problem === undefined && <ErrorText>Couldn&apos;t check the deck with these swaps.</ErrorText>}
    </section>
  );
}

/** The upgrades while they are looked for: their tiles, the cards face down until they are known. */
function UpgradesLoading() {
  return (
    <div role="status" aria-label="Looking for upgrades">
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
