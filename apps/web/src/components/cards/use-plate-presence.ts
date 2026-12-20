"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { frameBatch } from "./ink-frames";
import { holdPlateMotion, releasePlateMotion } from "./plate-motion";

type Key = string | number;

/**
 * A plate's erase takes well under a second (its colour drains, its strokes wipe, after its column's lag). One that
 * hasn't reported in this long never will (its erase was lost: a background tab, a hot reload, a browser quirk), and
 * is let go, so one plate can never hold the whole list, and every move waiting on it, still.
 */
const ERASE_TIMEOUT_MS = 1500;

interface Present<E> {
  key: Key;
  groupKey: Key;
  entry: E;
  leaving: boolean;
  /** Erased (or never seen): it keeps its place, blank, until every plate leaving with it is done too. */
  done: boolean;
  /** How many times a filter has hidden it: a report from an earlier erase (shown and hidden since) doesn't count. */
  hidden: number;
}

interface Report {
  key: Key;
  hidden: number;
}

interface State<G, E> {
  /** The groups this state was worked out from. */
  source: readonly G[];
  shown: Present<E>[];
  /** The latest group objects by key (a group's label or count may change while its plates erase). */
  groups: Map<Key, G>;
}

export interface PresentEntry<E> {
  entry: E;
  /** Erasing: the filter hid it, but it stays on the page until its erase is done (`gone`). */
  leaving: boolean;
  gone: () => void;
}

export interface PresentGroup<G, E> {
  group: G;
  entries: PresentEntry<E>[];
}

/**
 * The groups and plates of a filtered list as the page should show them, so a filter's change never jumps (the plates'
 * side of `plate-motion`). A plate the filter hides isn't dropped: it stays where it is, marked leaving, and erases (its
 * colour drains back into the ink, its strokes wipe); the list keeps its shape, erased plates holding their blank
 * places, until the last one says it is gone, then takes the new shape in one step, which `plate-motion` eases. A plate shown again before it is gone just turns round and paints back in from
 * where its erase had got to. New plates wait for that step, so they paint into their final places.
 */
export function usePlatePresence<G, E>(
  groups: readonly G[],
  groupKey: (group: G) => Key,
  entriesOf: (group: G) => readonly E[],
  entryKey: (entry: E) => Key,
  /**
   * Whether a group's plates are on the page (false for a closed group, or a list shown as images): a hidden entry of
   * one that isn't has no plate to erase, so it is done at once instead of waiting for a report that can't come.
   */
  mounted: (group: G) => boolean = () => true,
): PresentGroup<G, E>[] {
  const keys = useRef({ groupKey, entriesOf, entryKey });
  useLayoutEffect(() => {
    keys.current = { groupKey, entriesOf, entryKey };
  });

  const [state, setState] = useState<State<G, E>>(() => settled(groups, groupKey, entriesOf, entryKey));
  // Worked out during render (React's pattern for state that follows a prop): `groups` must keep its identity between
  // renders (the callers memoise it), or this would never settle.
  let current = state;
  if (state.source !== groups) current = next(state, groups, groupKey, entriesOf, entryKey);
  // Hidden plates nobody can see erase (their group is closed, or the list shows images) are done already.
  const groupOf = current.groups;
  const unseen = current.shown.filter((x) => x.leaving && !x.done && !mounted(groupOf.get(x.groupKey)!));
  if (unseen.length > 0) {
    current = afterDone(
      current,
      unseen.map((x) => ({ key: x.key, hidden: x.hidden })),
      { groupKey, entriesOf, entryKey },
    );
  }
  if (current !== state) setState(current);

  const erasing = current.shown.some((s) => s.leaving);
  useLayoutEffect(() => {
    if (!erasing) return;
    holdPlateMotion();
    return releasePlateMotion;
  }, [erasing]);

  const [markDone] = useState(() => (reports: Report[]) => setState((s) => afterDone(s, reports, keys.current)));
  // Erases finish a few ms apart: their reports are applied once a frame, so a wave of them is one update, not one each.
  const [reportGone] = useState(() => frameBatch<Report>(markDone));
  // One `gone` per plate and hiding, so a plate whose own state didn't change never re-renders (`CardPlate` is memoised),
  // and its report says which hiding its erase belongs to.
  const [goneFor] = useState(() => new Map<string, () => void>());

  // The watchdog: a plate still leaving `ERASE_TIMEOUT_MS` after it was hidden is let go, reported or not.
  const hiddenAt = useRef(new Map<string, number>());
  useEffect(() => {
    const now = performance.now();
    const waiting = new Map<string, Report>();
    for (const x of current.shown) {
      if (!x.leaving || x.done) continue;
      const id = `${x.key}#${x.hidden}`;
      waiting.set(id, { key: x.key, hidden: x.hidden });
      if (!hiddenAt.current.has(id)) hiddenAt.current.set(id, now);
    }
    for (const id of [...hiddenAt.current.keys()]) if (!waiting.has(id)) hiddenAt.current.delete(id);
    if (waiting.size === 0) return;
    const first = Math.min(...[...waiting.keys()].map((id) => hiddenAt.current.get(id)!));
    const timer = window.setTimeout(
      () => {
        const late = performance.now() - ERASE_TIMEOUT_MS;
        markDone([...waiting].filter(([id]) => hiddenAt.current.get(id)! <= late).map(([, r]) => r));
      },
      Math.max(0, first + ERASE_TIMEOUT_MS - now),
    );
    return () => window.clearTimeout(timer);
  }, [current, markDone]);

  return useMemo(() => {
    const out: PresentGroup<G, E>[] = [];
    let last: PresentGroup<G, E> | null = null;
    let lastKey: Key | null = null;
    for (const s of current.shown) {
      if (!last || lastKey !== s.groupKey) {
        last = { group: current.groups.get(s.groupKey)!, entries: [] };
        lastKey = s.groupKey;
        out.push(last);
      }
      const id = `${s.key}#${s.hidden}`;
      let gone = goneFor.get(id);
      if (!gone) {
        const report = { key: s.key, hidden: s.hidden };
        gone = () => reportGone(report);
        goneFor.set(id, gone);
        goneFor.delete(`${s.key}#${s.hidden - 1}`);
      }
      last.entries.push({ entry: s.entry, leaving: s.leaving, gone });
    }
    return out;
  }, [current, goneFor, reportGone]);
}

/**
 * `state` with the reported plates done, each if the report is from its latest hiding; the last one done and the list
 * takes its new shape, all at once.
 */
function afterDone<G, E>(
  state: State<G, E>,
  reports: Report[],
  k: { groupKey: (group: G) => Key; entriesOf: (group: G) => readonly E[]; entryKey: (entry: E) => Key },
): State<G, E> {
  const fresh = new Map(reports.map((r) => [r.key, r.hidden]));
  const isFresh = (x: Present<E>) => x.leaving && !x.done && fresh.get(x.key) === x.hidden;
  if (!state.shown.some(isFresh)) return state;
  const shown = state.shown.map((x) => (isFresh(x) ? { ...x, done: true } : x));
  if (shown.some((x) => x.leaving && !x.done)) return { ...state, shown };
  return settled(state.source, k.groupKey, k.entriesOf, k.entryKey);
}

function settled<G, E>(
  groups: readonly G[],
  groupKey: (group: G) => Key,
  entriesOf: (group: G) => readonly E[],
  entryKey: (entry: E) => Key,
): State<G, E> {
  const shown: Present<E>[] = [];
  const byKey = new Map<Key, G>();
  for (const group of groups) {
    const g = groupKey(group);
    byKey.set(g, group);
    for (const entry of entriesOf(group))
      shown.push({ key: `${g}:${entryKey(entry)}`, groupKey: g, entry, leaving: false, done: false, hidden: 0 });
  }
  return { source: groups, shown, groups: byKey };
}

/** The state after the filter changed to `groups`: plates it hides start (or keep) erasing in place; if none, the new shape. */
function next<G, E>(
  state: State<G, E>,
  groups: readonly G[],
  groupKey: (group: G) => Key,
  entriesOf: (group: G) => readonly E[],
  entryKey: (entry: E) => Key,
): State<G, E> {
  const target = settled(groups, groupKey, entriesOf, entryKey);
  const wanted = new Map(target.shown.map((s) => [s.key, s]));
  if (state.shown.every((s) => wanted.has(s.key))) return target;
  const merged = new Map(state.groups);
  for (const [k, g] of target.groups) merged.set(k, g);
  return {
    source: groups,
    groups: merged,
    shown: state.shown.map((s) => {
      const now = wanted.get(s.key);
      if (now) return { ...now, leaving: false, done: false, hidden: s.hidden };
      // Newly hidden: a fresh erase, whose report is the one that counts.
      return s.leaving ? s : { ...s, leaving: true, done: false, hidden: s.hidden + 1 };
    }),
  };
}
