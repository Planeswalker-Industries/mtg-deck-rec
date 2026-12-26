"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CardId, CardSummary, ComboRef, DeckAnalysis, FixCard, FixResult, RecContext, StatChoices } from "@mtg/core/contract";
import { limitOver, limitUseText } from "@mtg/core/commander";
import {
  BRACKET_LINE,
  CURVE_LINE,
  comboPiecesToKeep,
  deckBeforeFixes,
  deckKey,
  fixBrowser,
  fixSelectionAllowed,
  fixLines,
  MAX_FIX_IN_OPTIONS,
  MAX_FIX_OUT_OPTIONS,
  reportWithMoves,
  roundAddedIds,
  stateFlips,
  targetsAtBracket,
  toTallyCard,
  workingDeck,
  type BracketInput,
  type DeckStatsReport,
  type FixBrowser,
  type FixInput,
  type FixLine,
  type FixMove,
  type JourneyState,
  type TallyMove,
} from "@mtg/core/journey";
import type { CardPrintingMap } from "@/components/cards/card-printings";
import { preloadCardImages } from "@/components/cards/dealt-card";
import { getApis } from "@/lib/api/client";
import { CARD_IMAGES_AHEAD } from "@/lib/constants";
import { LEGAL_LINE } from "../review/line-meta";
import type { Async } from "../use-deck-tool";
import { blockedWords } from "./blocked-words";
import type { DeckJourney } from "./use-deck-journey";
import { useFixPlan } from "./use-fix-plan";

/** A Deck stats score: lines in line of lines counted. */
export interface StatScore {
  okCount: number;
  total: number;
}

/** A line as Finish and the auto-fix preview name it: its label, and its count against the target where it has one. */
export interface FixLineLabel {
  label: string;
  value?: number;
  target?: number;
}

const NO_ADDS: ReadonlyMap<CardId, readonly ComboRef[]> = new Map();

/** Cards found ahead of the one on screen on each list, after it shows: › and a swipe have the next ones ready. */
const BROWSE_AHEAD = 2;

/** The pair on screen: an index into the browser's cards to take out, and one into that card's cards to put in. */
interface FixCursor {
  browser: FixBrowser | null;
  out: number;
  in: number;
}

/** How long the browser's lists are, once their ends are found: the cards to take out, and each one's cards to put in. */
interface FixLengths {
  browser: FixBrowser | null;
  outs: number | null;
  ins: ReadonlyMap<number, number>;
}

/**
 * A list's length, once the cards found up to `BROWSE_AHEAD` past `at` show its end (a null past the last card, or
 * the cap reached); null while it runs on past them. Finds those cards, which the browser keeps.
 */
function lengthAhead(cardAt: (index: number) => CardSummary | null, at: number, cap: number): number | null {
  for (let index = at + 1; index <= at + BROWSE_AHEAD; index += 1) {
    if (index >= cap) return cap;
    if (cardAt(index) === null) return index;
  }
  return null;
}

/**
 * The cards a browse from (`out`, `in`) deals next, whose images are fetched ahead (T104): the next cards to take out
 * (each with its first card to put in, as › on OUT shows it) and the next cards to put in for this one.
 */
function cardsAhead(browser: FixBrowser, out: number, inIndex: number): (CardSummary | null)[] {
  const cards: (CardSummary | null)[] = [];
  for (let step = 1; step <= CARD_IMAGES_AHEAD; step += 1) {
    if (out + step < MAX_FIX_OUT_OPTIONS && browser.out(out + step)) cards.push(browser.out(out + step), browser.in(out + step, 0));
    if (inIndex + step < MAX_FIX_IN_OPTIONS) cards.push(browser.in(out, inIndex + step));
  }
  return cards;
}

/** The lengths learned with the pair at (`out`, `in`) on screen, kept with the ones learned before for the same browser. */
function learnLengths(known: FixLengths, browser: FixBrowser, out: number, inIndex: number): FixLengths {
  const base = known.browser === browser ? known : { browser, outs: null, ins: new Map<number, number>() };
  const outs = base.outs ?? lengthAhead((o) => browser.out(o), out, MAX_FIX_OUT_OPTIONS);
  const ins = base.ins.get(out) ?? lengthAhead((i) => browser.in(out, i), inIndex, MAX_FIX_IN_OPTIONS);
  if (base === known && outs === known.outs && ins === (known.ins.get(out) ?? null)) return known;
  return { browser, outs, ins: ins === null ? base.ins : new Map(base.ins).set(out, ins) };
}

/** The settings a pool was read with, as one comparable value: a change asks for the pool again. */
function settingsKey(context: RecContext): string {
  const { ownership } = context;
  const collection =
    ownership === null
      ? "none"
      : ownership.kind === "session"
        ? `session:${ownership.catalogEpoch}:${ownership.ownedCardIds.length}`
        : `${ownership.kind}:${ownership.deckId ?? ""}`;
  // The card cap shapes the pool; the spend left doesn't (the engine reads it on every move, T091).
  return [
    context.bracket,
    context.includeGameChangers,
    collection,
    context.ownershipMode ?? "",
    (context.buyFor ?? []).join(","),
    context.budget?.cardCapUsd ?? "",
  ].join("|");
}

/**
 * Fix on top of the journey (T087), the step the screen calls Review: reads the pool (`recs.fix`) while the round is on
 * Review or Finish, and pairs the moves on the deck as it stands (`nextFixMove`, `planFixes`, `fixLines`), so one read
 * serves every move made from it. The pool is read again when the deck changed outside Fix, when the settings change,
 * after an auto-fix is applied, and when Undo steps back past the deck it was read for.
 *
 * Review shows its overview until a correction is opened at a line, and returns to it once that line has no pair left.
 * A bracket the deck no longer fits brings the round back to the overview.
 */
export function useFix({
  journey,
  analysis,
  context,
  report,
  choices,
  overBracketAdds = NO_ADDS,
  printings,
}: {
  /** The printings the deck tool shows (v51), so the cards fetched ahead are the images it will show. */
  printings: CardPrintingMap;
  journey: DeckJourney;
  analysis: DeckAnalysis | null;
  context: RecContext | null;
  /** Deck stats for the deck as it stands: the lines' labels and counts, and whether the bracket fits. */
  report: DeckStatsReport | null;
  choices: StatChoices;
  overBracketAdds?: ReadonlyMap<CardId, readonly ComboRef[]>;
}) {
  const { state, tally } = journey;
  const phase = state?.phase ?? null;
  const wanted = phase === "fix" || phase === "review";
  /** Bumped to ask for the pool again for the same deck and settings. */
  const [generation, setGeneration] = useState(0);
  const [pool, setPool] = useState<{ key: string; fixes: number; value: Async<FixResult> } | null>(null);
  /**
   * The line the correction on screen works on, opened from the overview or a "Fix" link; null shows the overview. Not
   * saved with the round, so a reload or a resumed round lands on the overview.
   */
  const [correction, setCorrection] = useState<string | null>(null);
  if (correction !== null && phase !== "fix") setCorrection(null);
  /** The lines a detour's later trades bring back, the one the correction has moved to first. */
  const [owed, setOwed] = useState<readonly string[]>([]);
  /** The last correction that ran out of pairs, and the deck it ended on: said on the overview while the deck is that one. */
  const [ended, setEnded] = useState<{ line: string; state: JourneyState } | null>(null);

  // New play-rate data for the same deck is a new analysis: the pool's scores were made with the old one.
  const [seenAnalysis, setSeenAnalysis] = useState(analysis);
  if (seenAnalysis !== analysis) {
    setSeenAnalysis(analysis);
    setGeneration(generation + 1);
    // A different deck starts on the overview; the same one read again keeps the correction on screen.
    if (!seenAnalysis || !analysis || deckKey(seenAnalysis.deck) !== deckKey(analysis.deck)) setCorrection(null);
  }

  const chosenBracket = context?.bracket ?? null;
  const competitive = context?.competitive;
  /** Deck stats' targets at the asked bracket's group (T143), as the sheet shows them. */
  const targets = useMemo(
    () =>
      chosenBracket === null
        ? (analysis?.statTargets ?? null)
        : targetsAtBracket(analysis?.statTargets ?? null, chosenBracket, competitive),
    [analysis, chosenBracket, competitive],
  );
  /** Without targets Deck stats has no lines, so Fix has nothing to bring in line and asks for no pool. */
  const noTargets = analysis !== null && targets === null;
  const key = wanted && state && context && targets ? `${deckKey(deckBeforeFixes(state))}|${settingsKey(context)}|${generation}` : null;
  // Undo stepped back past the deck the pool was read for (an auto-fix it was read after): its deck cards are not this deck's.
  if (pool && key !== null && pool.key === key && state && state.fixes.length < pool.fixes) setGeneration(generation + 1);

  /** What the request reads, as of the latest render: the request goes out per key, not per render. */
  const inputs = useRef({ state, context });
  useEffect(() => {
    inputs.current = { state, context };
  });
  useEffect(() => {
    const { state, context } = inputs.current;
    if (key === null || !state || !context) return;
    let live = true;
    const fixes = state.fixes.length;
    void getApis()
      .recs.fix({ context: { ...context, deck: workingDeck(state) } })
      .then((r) => {
        if (!live) return;
        setPool({ key, fixes, value: r.ok ? { status: "ready", data: r.data } : { status: "error", message: r.error.message } });
      });
    return () => {
      live = false;
    };
  }, [key]);

  const current = pool !== null && pool.key === key ? pool.value : null;
  const result = current?.status === "ready" ? current.data : null;
  const bracket = useMemo(
    (): BracketInput | null =>
      analysis && chosenBracket !== null
        ? { chosen: chosenBracket, competitive, signals: analysis.bracketSignals, combos: analysis.combos, overBracketAdds }
        : null,
    [analysis, chosenBracket, competitive, overBracketAdds],
  );
  // The journey builds its protected pieces afresh each render: keyed by their ids, so the browser (and the pair the
  // player browsed to) lasts until they change.
  const protectedKey = [...journey.protectedPieces.keys()].join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- read through its key, which changes when the ids do
  const protectedPieceIds = useMemo(() => [...journey.protectedPieces.keys()], [protectedKey]);
  const spendLeftUsd = context?.budget?.spendLeftUsd;
  /** Cards the deck holds too many copies of (Deck stats' SINGLETON_VIOLATION, v46): Fix takes out the extra ones. */
  const copyLimits = useMemo(
    () =>
      new Map(
        (analysis?.issues ?? []).flatMap((issue) =>
          issue.code === "SINGLETON_VIOLATION" && issue.cardId !== undefined && issue.limit !== undefined
            ? [[issue.cardId, issue.limit] as const]
            : [],
        ),
      ),
    [analysis],
  );

  const input = useMemo((): FixInput | null => {
    if (!result || !state || !tally || !targets || !bracket) return null;
    // A drop below the bracket is Fix's to put right when the deck wasn't under it before Fix's own moves.
    const rolesIn = new Map(result.pool.ins.map((c) => [c.card.id, c.roles]));
    const counted = (card: CardSummary) => toTallyCard(card, card.roles ?? rolesIn.get(card.id) ?? analysis?.cardRoles[card.id] ?? []);
    const powered = result.pool.power ? { ...bracket, signals: { ...bracket.signals, power: result.pool.power } } : bracket;
    const unfixed = [...state.fixes].reverse().map((m) => ({ in: counted(m.out), out: counted(m.in) }));
    const floorHeld = unfixed.length === 0 ? undefined : !reportWithMoves(tally, targets, powered, choices, unfixed).bracket.under;
    return {
      floorHeld,
      tally,
      targets,
      bracket,
      pool: result.pool,
      skipped: state.declinedFixes,
      choices,
      addedIds: roundAddedIds(state),
      protectedIds: [...new Set([...comboPiecesToKeep(bracket, targets.bracketLimits), ...protectedPieceIds])],
      illegalIds: result.illegalIds,
      copyLimits,
      spendLeftUsd,
    };
  }, [result, state, tally, targets, bracket, choices, protectedPieceIds, copyLimits, spendLeftUsd, analysis]);

  // The overview offers "Preview fixes" only where there is a plan, so it is made, in a worker, once the overview is up.
  const { plan, makeNow } = useFixPlan(input, phase === "fix" && correction === null);

  // The correction's pairs, first nextFixMove's. A new browser (after a move or a skip) starts both lists over.
  const browser = useMemo(
    () => (input && correction !== null ? fixBrowser({ ...input, focusLine: correction }) : null),
    [input, correction],
  );
  // The browser moves on to another line when this one has no pair left (it is in range, or nothing can be traded): the
  // correction is over. It also ends where there can be no pair at all, and the overview says why the cards didn't load.
  if (correction !== null && phase === "fix" && state) {
    if (noTargets || current?.status === "error") setCorrection(null);
    else if (input && browser?.line !== correction) {
      setCorrection(null);
      setEnded({ line: correction, state });
    }
  }
  // A cursor set on an earlier browser reads as (0, 0): no state is written while rendering.
  const [cursor, setCursor] = useState<FixCursor>({ browser, out: 0, in: 0 });
  const outIndex = cursor.browser === browser ? cursor.out : 0;
  const inIndex = cursor.browser === browser ? cursor.in : 0;
  const [lengths, setLengths] = useState<FixLengths>({ browser, outs: null, ins: new Map() });
  const known = lengths.browser === browser ? lengths : null;
  const outCount = known?.outs ?? null;
  const inCount = known?.ins.get(outIndex) ?? null;

  /** The pair on screen, which Swap makes and Skip passes on. Every index the cursor reaches has a card. */
  const move = useMemo((): FixMove | null => {
    if (!browser || browser.line !== correction) return null;
    const out = browser.out(outIndex);
    const cardIn = browser.in(outIndex, inIndex);
    return out && cardIn ? { line: browser.line, out, in: cardIn } : null;
  }, [browser, correction, outIndex, inIndex]);

  // After the pair shows, find the cards a browse would show next, so the tap that asks for them doesn't wait, and fetch
  // their images (in the printings shown), so they are dealt face up.
  useEffect(() => {
    if (!browser) return;
    const timer = setTimeout(() => {
      setLengths((l) => learnLengths(l, browser, outIndex, inIndex));
      preloadCardImages(cardsAhead(browser, outIndex, inIndex), printings);
    });
    return () => clearTimeout(timer);
  }, [browser, outIndex, inIndex, printings]);

  /** Moves the cursor, when the card it moves to exists; at an end it learns the list's length instead. */
  const browseTo = (out: number, inAt: number) => {
    if (!browser || out < 0 || inAt < 0) return;
    if (browser.out(out) !== null && browser.in(out, inAt) !== null) setCursor({ browser, out, in: inAt });
    else setLengths((l) => learnLengths(l, browser, outIndex, inIndex));
  };
  // No count is shown (owner, 2026-11-24): a list's length, once known, only says whether › has a card to go to.
  const browse = {
    canNextOut: outCount === null || outIndex + 1 < outCount,
    canPreviousOut: outIndex > 0,
    canNextIn: inCount === null || inIndex + 1 < inCount,
    canPreviousIn: inIndex > 0,
    nextOut: () => browseTo(outIndex + 1, 0),
    previousOut: () => browseTo(outIndex - 1, 0),
    nextIn: () => browseTo(outIndex, inIndex + 1),
    previousIn: () => browseTo(outIndex, inIndex - 1),
  };

  // Read by the overview and Finish alone. A correction skips it: every line's trades are looked through for it, which
  // with the pair's own search would hold up each Skip and Swap.
  const lines = useMemo((): FixLine[] => (input && correction === null ? fixLines(input) : []), [input, correction]);

  const { goTo } = journey;
  /** A bracket change the deck doesn't fit, part way through Swap or Finish, brings the round back to the overview. */
  const lastBracket = useRef(chosenBracket);
  const overBracket = report !== null && !report.bracket.ok;
  useEffect(() => {
    const changed = lastBracket.current !== null && chosenBracket !== null && lastBracket.current !== chosenBracket;
    lastBracket.current = chosenBracket;
    if (!changed || !overBracket || (phase !== "replace" && phase !== "review")) return;
    // Queued rather than called here: the move sets state, which an effect body must not do synchronously.
    queueMicrotask(() => goTo("fix"));
    // Runs on a bracket change; the phase and the report are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenBracket]);

  const fixCards = useMemo(() => new Map<CardId, FixCard>((result?.pool.ins ?? []).map((c) => [c.card.id, c])), [result]);
  const rolesOf = (card: CardSummary) => card.roles ?? fixCards.get(card.id)?.roles ?? analysis?.cardRoles[card.id] ?? [];
  const tallyCard = (card: CardSummary | null) => (card ? toTallyCard(card, rolesOf(card)) : null);
  const asTallyMove = (m: { in: CardSummary | null; out: CardSummary | null }): TallyMove => ({
    in: tallyCard(m.in),
    out: tallyCard(m.out),
  });

  /**
   * The deck graded with moves made: the card on screen answered, for Deck stats. Its lines' `start` values are the
   * moved deck's own, so only values and states are read from it.
   */
  function reportWith(moves: readonly { in: CardSummary | null; out: CardSummary | null }[]): DeckStatsReport | null {
    if (!tally || !targets || !bracket) return null;
    return reportWithMoves(
      tally,
      targets,
      result?.pool.power ? { ...bracket, signals: { ...bracket.signals, power: result.pool.power } } : bracket,
      choices,
      moves.map(asTallyMove),
    );
  }

  /** The score with moves made: the moves selected in the auto-fix preview. */
  function scoreWith(moves: readonly { in: CardSummary | null; out: CardSummary | null }[]): StatScore | null {
    const report = reportWith(moves);
    return report && { okCount: report.okCount, total: report.total };
  }

  /** A line's name and count as Deck stats shows them. */
  function lineLabel(line: string): FixLineLabel {
    if (line === LEGAL_LINE) return { label: "Not legal here" };
    if (line === BRACKET_LINE) {
      // The limits the deck breaks, "Permanent Fast Mana 1 of 0"; a combo or the power reading alone names the bracket.
      const broken = (report?.bracket.limits ?? []).filter(limitOver).map(limitUseText);
      return { label: broken.length > 0 ? broken.join(", ") : `Bracket ${chosenBracket ?? ""}`.trim() };
    }
    if (line === CURVE_LINE) return { label: "Mana curve" };
    const stat = report?.stats.find((s) => s.key === line);
    return stat ? { label: stat.label, value: stat.value, target: stat.target } : { label: line };
  }

  /** A line that a trade puts off or brings back, as a sentence names it. */
  function lineName(line: string): string {
    if (line === BRACKET_LINE) return `bracket ${chosenBracket ?? ""}`;
    if (line === CURVE_LINE) return "the mana curve";
    return lineLabel(line).label;
  }

  /**
   * What the correction says when its pair is part of a detour (`FixBrowser.restores`): before the first trade, what it
   * puts off; on the trades after, what they bring back. Null for any other pair.
   */
  function detourWords(): string | null {
    if (!browser || correction === null || browser.line !== correction) return null;
    const [lost] = browser.restores;
    if (lost !== undefined) {
      return lost === BRACKET_LINE
        ? `This trade drops the deck below ${lineName(lost)}. The next one brings it back.`
        : `This trade puts ${lineName(lost)} out of range. The next one brings it back.`;
    }
    if (owed[0] !== correction) return null;
    const happened =
      correction === BRACKET_LINE
        ? `Your last trade dropped the deck below ${lineName(correction)}.`
        : `Your last trade put ${lineName(correction)} out of range.`;
    // The pair browsed to may only move the line closer, so the promise is made of a pair that keeps it.
    const after = move ? reportWith([move]) : null;
    return after && passes(after, correction) ? `${happened} This one brings it back.` : happened;
  }

  /** Whether a graded deck passes the check a line stands for. */
  function passes(graded: DeckStatsReport, line: string): boolean {
    if (line === BRACKET_LINE) return graded.bracket.ok && !graded.bracket.under;
    if (line === CURVE_LINE) return graded.curve.ok;
    return graded.stats.find((s) => s.key === line)?.ok ?? false;
  }

  /**
   * What the pair on screen costs where nothing brings it back: a card that breaks a rule, or one over the bracket's
   * limits, is traded out whatever it takes. Null for a pair that costs nothing, and for a detour (`detourWords`).
   */
  function costWords(): string | null {
    if (!move || !report || !browser || browser.restores.length > 0) return null;
    if (move.line !== LEGAL_LINE && move.line !== BRACKET_LINE) return null;
    const now = reportWith([]);
    const after = reportWith([move]);
    if (!now || !after) return null;
    const costs = [
      ...(after.bracket.under && !now.bracket.under ? [`drops the deck below ${lineName(BRACKET_LINE)}`] : []),
      ...[...stateFlips(now, after)]
        .filter(([line, state]) => state === "off" && line !== BRACKET_LINE)
        .map(([line]) => `puts ${lineName(line)} out of range`),
    ];
    return costs.length > 0 ? `This trade ${costs.join(" and ")}, and nothing here brings it back.` : null;
  }

  /** Why a line has a card to trade or not. */
  const choiceFor = (line: string) => ({ collectionOnly: journey.add.collectionOnly, bought: choices[line] === "buy" });

  /**
   * Why a line has no card to trade, in Finish's words; null while it has one. Skipped pairs don't count: opening the
   * line offers them again.
   */
  function blocked(line: string): string | null {
    const reason = lines.find((l) => l.line === line)?.blocked;
    return reason && reason !== "skipped" ? blockedWords(reason, choiceFor(line)) : null;
  }

  /** What the overview says of a correction that ran out of pairs. */
  function endedWords(line: string): string {
    const stat = report?.stats.find((s) => s.key === line);
    const name =
      line === BRACKET_LINE
        ? `Bracket ${chosenBracket ?? ""}`
        : line === LEGAL_LINE
          ? "Not legal here"
          : (stat?.label ?? lineLabel(line).label);
    const reason = lines.find((l) => l.line === line)?.blocked;
    if (reason) return `${name}: ${blockedWords(reason, choiceFor(line))}.`;
    if (line === LEGAL_LINE) return "The cards in your 99 are legal now.";
    if (line === BRACKET_LINE) return `The deck fits bracket ${chosenBracket ?? ""}.`;
    if (line === CURVE_LINE) return "The mana curve is on target.";
    if (stat?.group === "colours") return `${name} now meet what the deck needs.`;
    // "Lands", "Basic lands" and the card types are plurals; the roles are not.
    const plural = stat?.group === "types" || stat?.group === "mana";
    return `${name} ${plural ? "are in their" : "is in its"} target range.`;
  }

  return {
    /** The cards to trade aren't in yet. A deck without targets asks for none. */
    pending: !noTargets && input === null && current?.status !== "error",
    /** Why they couldn't be loaded. */
    error: current?.status === "error" ? current.message : null,
    /** The line the correction on screen works on; null on the overview. */
    correction,
    /** The correction that just ran out of pairs (a new object each time), and what to say of it. */
    ended: correction === null && ended !== null && ended.state === state ? ended : null,
    endedText: correction === null && ended !== null && ended.state === state ? endedWords(ended.line) : null,
    blocked,
    /** Back to the overview. */
    close: () => {
      setOwed([]);
      setCorrection(null);
    },
    /** The pair on screen, or null on the overview (or while the pool isn't in). */
    move,
    /** The cards the pool says may not be in the deck, once it is in. */
    illegalIds: result?.illegalIds ?? null,
    /** The browse to the line's other pairs. Browsing records nothing. */
    browse,
    /** The in card as the pool sent it: whether it is owned, and the lines it would be bought for. */
    inCard: move ? (fixCards.get(move.in.id) ?? null) : null,
    /** Every counted line outside its band, with why it has no move when it has none. */
    lines,
    lineLabel,
    /** What the pair puts off or brings back, when it is part of a detour. */
    detourWords: detourWords(),
    /** What the pair costs when nothing brings it back. */
    costWords: costWords(),
    accept: () => {
      if (!move || !browser) return;
      journey.dispatch({ type: "fix", move });
      // A detour's first trade moves the correction on to what it put off, and each trade after to the next.
      const next = browser.restores.length > 0 ? browser.restores : owed[0] === move.line ? owed.slice(1) : [];
      setOwed(next);
      if (next[0] !== undefined) setCorrection(next[0]);
    },
    skip: () => {
      if (move) journey.dispatch({ type: "declineFix", inId: move.in.id, outId: move.out.id });
    },
    /**
     * "Preview fixes": the moves that leave the deck passing more checks, each found on the deck as the ones before leave
     * it. `busy` while they are being worked out; `disabled` where there are none, or they couldn't be.
     */
    preview: {
      busy: !noTargets && current?.status !== "error" && (input === null || plan.status === "making"),
      disabled: input === null || plan.status === "failed" || (plan.status === "ready" && plan.moves.length === 0),
      /** The moves to show, worked out now where no worker could; null when they can't be. */
      moves: () => (plan.status === "ready" ? plan.moves : makeNow()),
    },
    /** Whether the moves selected may be applied: never ones that pass fewer checks than the deck does now. */
    canApplyPlan: (moves: readonly FixMove[]) => !!input && fixSelectionAllowed(input, moves),
    /** Makes the chosen moves as one choice, and reads the pool again for the deck they leave. Their cards are the app's. */
    applyPlan: (moves: readonly FixMove[]) => {
      if (!input || moves.length === 0 || !fixSelectionAllowed(input, moves)) return;
      journey.dispatch(...moves.map((m) => ({ type: "fix" as const, move: { ...m, auto: true as const } })));
      setGeneration((g) => g + 1);
    },
    /** Opens a correction at a line (the overview's Find, Deck stats' and Finish's "Fix"); skipped pairs come back. */
    openAt: (line: string) => {
      setEnded(null);
      setOwed([]);
      setCorrection(line);
      if ((state?.declinedFixes.length ?? 0) > 0) journey.dispatch({ type: "retryFixes" });
      journey.goTo("fix");
    },
    reportWith,
    scoreWith,
    /** Whether Fix knows what it can do: false while the pool loads. */
    ready: input !== null || noTargets,
  };
}

export type Fix = ReturnType<typeof useFix>;
