"use client";

import { useEffect, useRef, useState } from "react";
import type { CardSummary, CommanderRequest, CommanderRequestStatus, DeckAnalysis, DeckIssueCode } from "@mtg/core/contract";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import type { RefreshStage } from "./use-deck-tool";

const POLL_MS = 2_000;
/** Reloading recommendations takes well under a second; each step stays up this long so it can be read. */
const STAGE_MIN_MS = 700;
/** Consecutive failed progress checks before the lookup is reported as lost. */
const MAX_POLL_FAILURES = 5;
/** A deck leads with one commander or a partner pair. */
const MAX_COMMANDERS = 2;
const ACTIVE: ReadonlySet<CommanderRequestStatus> = new Set(["queued", "checking", "collecting", "aggregating"]);
/** Issues that mean the command zone isn't a real commander or pair, so there's no play data to look up for it. */
const NO_LOOKUP: ReadonlySet<DeckIssueCode> = new Set(["INVALID_COMMANDER", "MISSING_COMMANDER", "INVALID_PARTNER_PAIR"]);
const LOST_TRACK = "Lost track of the deck lookup. Analyze the deck again to check on it.";
const STOPPED = "The deck lookup stopped unexpectedly.";

/**
 * Each commander has its own lookup: a partner pair has one per partner, in `commanders` order. Every phase but idle
 * names the commanders it is about.
 */
export type LookupState =
  | { phase: "idle" }
  /**
   * The commander or pair has too little deck data and some partner has no lookup: ask whether to pull decks.
   * `requests[i]` is partner i's active or recent lookup, null where it has none. `deckCount` is how many decks the
   * deck's commander key has now (0 or a few), so the sheet says which. While the collector is offline the state is set
   * but the sheet stays closed.
   */
  | {
      phase: "prompt";
      commanders: CardSummary[];
      requests: (CommanderRequest | null)[];
      deckCount: number;
      estimatedSeconds: number;
      collectorOnline: boolean;
      starting: boolean;
      error: string | null;
    }
  /** The visitor chose not to wait; they can still start a lookup from the deck tool. */
  | {
      phase: "declined";
      commanders: CardSummary[];
      requests: (CommanderRequest | null)[];
      deckCount: number;
      estimatedSeconds: number;
      collectorOnline: boolean;
    }
  /**
   * `found[i]` is true for the first update after the source reported how many decks it lists for partner i. `stage` is
   * set while recommendations reload, once every lookup has ended.
   */
  | { phase: "running"; commanders: CardSummary[]; requests: CommanderRequest[]; stage: RefreshStage | null; found: boolean[] }
  /** Play data arrived. A partner's own lookup may still have ended short; the sheet says which. */
  | { phase: "complete"; commanders: CardSummary[]; requests: CommanderRequest[] }
  /** Too few decks: the source lists too few, too few of the collected decks could be used, or a partner's lookup failed. */
  | { phase: "not_enough"; commanders: CardSummary[]; requests: CommanderRequest[] }
  | { phase: "failed"; commanders: CardSummary[]; message: string };

/** One run's lookups, updated in place as each one's polls answer. `fresh[i]`: partner i's lookup was seen to finish. */
interface Watch {
  commanders: CardSummary[];
  requests: CommanderRequest[];
  found: boolean[];
  fresh: boolean[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A lone commander or a valid partner pair with no play data can have decks looked up. */
function lookupCommanders(analysis: DeckAnalysis | null): CardSummary[] {
  if (!analysis || analysis.commanderKey.confidence !== "none") return [];
  const { commanders } = analysis.commanderKey;
  if (commanders.length === 0 || commanders.length > MAX_COMMANDERS) return [];
  return analysis.issues.some((i) => NO_LOOKUP.has(i.code)) ? [] : commanders;
}

/** Why every lookup failed: a lone commander's reason, or each partner's. */
function failedMessage(requests: readonly CommanderRequest[]): string {
  const reason = (r: CommanderRequest) => r.error ?? STOPPED;
  const [only] = requests;
  if (only && requests.length === 1) return reason(only);
  return requests.map((r) => `${displayName(r.commander)}: ${reason(r)}`).join(" ");
}

/**
 * Deck lookups for a commander or partner pair we have no play data for: asks the visitor, starts or joins each
 * partner's shared lookup, follows their progress, then reloads recommendations once all of them have ended. Every async
 * step checks a run counter, so a newer deck or a reset drops responses from an older one.
 */
export function useCommanderLookup(refresh: (onStage: (stage: RefreshStage) => Promise<void>) => Promise<DeckAnalysis | null>) {
  const [state, setState] = useState<LookupState>({ phase: "idle" });
  const [open, setOpen] = useState(false);
  const run = useRef(0);
  const refreshRef = useRef(refresh);

  useEffect(() => {
    refreshRef.current = refresh;
  });
  useEffect(
    () => () => {
      run.current++;
    },
    [],
  );

  /** Records partner i's latest progress and polls it again while it runs. `previous` is null for the first sighting. */
  function track(id: number, watch: Watch, i: number, request: CommanderRequest, previous: CommanderRequest | null) {
    watch.requests[i] = request;
    watch.found[i] = previous !== null && previous.decksListed === null && request.decksListed !== null;
    // A lookup that had already finished when first seen left this deck without data: it brings nothing new.
    if (request.status === "done" && previous !== null) watch.fresh[i] = true;
    if (ACTIVE.has(request.status)) void poll(id, watch, i, request, 0);
  }

  /** Shows every lookup's progress while any runs; once all have ended, reloads or says why there's no data. */
  function update(id: number, watch: Watch) {
    const { commanders, requests, found, fresh } = watch;
    if (requests.some((r) => ACTIVE.has(r.status))) {
      setState({ phase: "running", commanders, requests: [...requests], stage: null, found: [...found] });
    } else if (fresh.some(Boolean)) {
      void finish(id, watch);
    } else if (requests.every((r) => r.status === "failed")) {
      setState({ phase: "failed", commanders, message: failedMessage(requests) });
    } else {
      // Not enough decks, or lookups that finished before this deck was analyzed and still left it without data.
      setState({ phase: "not_enough", commanders, requests: [...requests] });
    }
  }

  async function poll(id: number, watch: Watch, i: number, request: CommanderRequest, failures: number) {
    await sleep(POLL_MS);
    if (id !== run.current) return;
    const r = await getApis().actions.getCommanderRequest({ requestId: request.id });
    if (id !== run.current) return;
    if (r.ok) {
      track(id, watch, i, r.data, request);
    } else if (failures + 1 < MAX_POLL_FAILURES && r.error.code !== "NOT_FOUND") {
      void poll(id, watch, i, request, failures + 1);
      return;
    } else {
      // This partner's lookup is lost; the other partner's still runs to its end.
      track(id, watch, i, { ...request, status: "failed", error: LOST_TRACK }, request);
    }
    update(id, watch);
  }

  async function finish(id: number, watch: Watch) {
    const { commanders } = watch;
    const requests = [...watch.requests];
    const found = requests.map(() => false);
    setState({ phase: "running", commanders, requests, stage: "rating", found });
    const analysis = await refreshRef.current(async (stage) => {
      if (id !== run.current) return;
      setState({ phase: "running", commanders, requests, stage, found });
      await sleep(STAGE_MIN_MS);
    });
    if (id !== run.current) return;
    if (!analysis) {
      setState({
        phase: "failed",
        commanders,
        message: "The decks are in, but reloading recommendations failed. Analyze the deck again to see them.",
      });
    } else if (analysis.commanderKey.confidence === "none") {
      setState({ phase: "not_enough", commanders, requests });
    } else {
      setState({ phase: "complete", commanders, requests });
    }
  }

  /** Follows every partner's lookup from its first sighting. */
  function follow(id: number, commanders: CardSummary[], requests: CommanderRequest[]) {
    const watch: Watch = {
      commanders,
      requests: [...requests],
      found: requests.map(() => false),
      fresh: requests.map(() => false),
    };
    requests.forEach((request, i) => track(id, watch, i, request, null));
    update(id, watch);
  }

  /** Call after each analysis: prompts for a lookup, or picks up the ones already running for the commanders. */
  async function check(analysis: DeckAnalysis | null) {
    const id = ++run.current;
    setState({ phase: "idle" });
    setOpen(false);
    const commanders = lookupCommanders(analysis);
    if (!analysis || commanders.length === 0) return;
    const { deckCount } = analysis.commanderKey;

    const results = await Promise.all(commanders.map((c) => getApis().actions.getCommanderCoverage({ commanderId: c.id })));
    if (id !== run.current) return;
    const coverage = results.flatMap((r) => (r.ok ? [r.data] : []));
    // Without coverage the deck tool still works on what cards do; there's just no offer to look up decks.
    if (coverage.length !== commanders.length) return;
    const requests = coverage.map((c) => c.request);
    const collectorOnline = coverage.every((c) => c.collectorOnline);
    const joined = requests.filter((r) => r !== null);
    if (joined.length < commanders.length) {
      // Each new lookup queues behind the one before it, so a pair waits about as long as both together.
      const estimatedSeconds = coverage.reduce((sum, c) => sum + (c.request ? 0 : c.estimatedSeconds), 0);
      setState({ phase: "prompt", commanders, requests, deckCount, estimatedSeconds, collectorOnline, starting: false, error: null });
      // An offline collector couldn't start the lookup for a while: no pop-up the visitor didn't ask for.
      if (collectorOnline) setOpen(true);
      return;
    }
    follow(id, commanders, joined);
    if (joined.some((r) => ACTIVE.has(r.status))) setOpen(true);
  }

  /** Starts a lookup for each partner that has none; a partner's active or recent lookup is joined as it is. */
  async function approve() {
    if (state.phase !== "prompt" && state.phase !== "declined") return;
    const { commanders, deckCount, estimatedSeconds, collectorOnline } = state;
    const requests = [...state.requests];
    const id = ++run.current;
    setState({ phase: "prompt", commanders, requests, deckCount, estimatedSeconds, collectorOnline, starting: true, error: null });
    setOpen(true);
    const missing = commanders.flatMap((c, i) => (requests[i] ? [] : [{ commander: c, i }]));
    const results = await Promise.all(
      missing.map(async ({ commander, i }) => ({ i, r: await getApis().actions.requestCommanderDecks({ commanderId: commander.id }) })),
    );
    if (id !== run.current) return;
    let error: string | null = null;
    for (const { i, r } of results) {
      if (r.ok) requests[i] = r.data;
      else error ??= r.error.message;
    }
    const started = requests.filter((r) => r !== null);
    if (error !== null || started.length < commanders.length) {
      // A lookup that did start is kept, so trying again asks only for the partner that was refused.
      setState({ phase: "prompt", commanders, requests, deckCount, estimatedSeconds, collectorOnline, starting: false, error });
      return;
    }
    follow(id, commanders, started);
  }

  /** Reopens the prompt after the visitor said "Not now". */
  function reconsider() {
    if (state.phase !== "declined") return;
    setState({ ...state, phase: "prompt", starting: false, error: null });
    setOpen(true);
  }

  /** Closing the sheet: declines a prompt, keeps a running lookup going in the background, dismisses a finished one. */
  function close() {
    setOpen(false);
    if (state.phase === "prompt" && !state.starting) {
      const { commanders, requests, deckCount, estimatedSeconds, collectorOnline } = state;
      setState({ phase: "declined", commanders, requests, deckCount, estimatedSeconds, collectorOnline });
    } else if (state.phase === "complete") {
      setState({ phase: "idle" });
    }
  }

  function reset() {
    run.current++;
    setState({ phase: "idle" });
    setOpen(false);
  }

  return { state, open, check, approve, reconsider, close, show: () => setOpen(true), reset };
}

export type CommanderLookup = ReturnType<typeof useCommanderLookup>;
