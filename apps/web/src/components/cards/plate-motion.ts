"use client";

import type { PlateScopeState } from "./plate-scope";

/*
 * How a filtered or sorted list of plates (`PlateScope`) changes shape. A plate a filter hides stays on the page while
 * it erases (`usePlatePresence`), so nothing moves under the brush. Once the last one is gone the list takes its new
 * shape, and the change is eased instead of jumping (FLIP): plates that stayed slide to their new places, each list
 * eases to its new height, a group's sheet a filter emptied folds away (a stand-in, as React has already removed it)
 * and one it brought back opens. New plates paint in meanwhile, as any plate does when it comes into view.
 *
 * Where everything stood is read before React changes the page: a scope's render notes every tracked plate and every
 * group sheet (a pass), and the pass settles once that render's commit is done (`settlePlateMotion`, from the scope's
 * layout effect). While plates erase the moves in flight hold where they are (`holdPlateMotion`) and carry on from
 * there, so a second change never snaps one.
 */

/** Plates slide, lists resize and sheets fold or open in this long. */
const SLIDE_MS = 420;
/** A slide leaves fast and settles gently, as a plate pushed across the table. */
const SLIDE_EASE = "cubic-bezier(0.2, 0.7, 0.2, 1)";
/** Moves smaller than this many px aren't worth a slide. */
const MIN_MOVE_PX = 0.5;
/**
 * A pass whose render hasn't committed in this long is dropped: a deferred render commits within a few frames, and a
 * snapshot older than this may no longer match the page (images loaded, the window resized).
 */
const PASS_MAX_AGE_MS = 1000;
const PLATE_PANEL = "[data-plate-panel]";
/** What a stand-in sheet must not carry: tours, labels and later passes find the real sheet by these. */
const STAND_IN_STRIPPED = ["id", "data-tour", "aria-labelledby", "data-plate-panel"];

interface PageBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Before {
  box: PageBox;
  list: Element | null;
  index: number;
  panel: Element | null;
}

/** A group's sheet (`data-plate-panel`) as it stood, so one a filter empties can leave a stand-in that folds away. */
interface PanelBefore {
  height: number;
  marginTop: string;
  marginBottom: string;
  parent: Element | null;
  /** Its later siblings, to find where it stood once some of them are gone too. */
  followers: Element[];
}

interface Pass {
  openedAt: number;
  before: Map<HTMLElement, Before>;
  lists: Map<Element, PageBox>;
  panels: Map<Element, PanelBefore>;
  /** Lists a plate joined or left in this pass. */
  changed: Set<Element>;
  /** Sheets that lost a plate a filter hid (not a closed group's, not the image view's). */
  emptied: Set<Element>;
}

const tracked = new Map<HTMLElement, PlateScopeState>();
/** Slides, resizes and opens in flight: a new shape starts from wherever they have got to. */
const moving = new Set<Animation>();
/** Sheets still opening: one a new shape cuts short carries on from the height it had reached. */
const opening = new Set<Element>();
/** Stand-ins folding away: they finish their fold even when the list changes again. */
const folding = new Set<Animation>();
let holds = 0;
let pass: Pass | null = null;
let settling = false;

/*
 * Busy: plates are erasing, or the list is sliding, resizing or folding into its new shape. Controls that would change
 * the list's shape underneath that (a group's heading) wait it out (`usePlateMotionBusy`).
 */
let busy = false;
const busyListeners = new Set<() => void>();

function updateBusy() {
  const now = holds > 0 || moving.size > 0 || folding.size > 0;
  if (now === busy) return;
  busy = now;
  for (const listener of busyListeners) listener();
}

/** Calls `listener` whenever the lists start or stop moving; returns the unsubscribe. */
export function subscribePlateMotion(listener: () => void): () => void {
  busyListeners.add(listener);
  return () => busyListeners.delete(listener);
}

/** Whether plates are erasing or a list is still easing into its new shape. */
export function plateMotionBusy(): boolean {
  return busy;
}

let motionQuery: MediaQueryList | null = null;
function reducedMotion(): boolean {
  motionQuery ??= window.matchMedia("(prefers-reduced-motion: reduce)");
  return motionQuery.matches;
}

function pageBox(el: Element): PageBox {
  const r = el.getBoundingClientRect();
  return { left: r.left + window.scrollX, top: r.top + window.scrollY, width: r.width, height: r.height };
}

/** Each child's place in `list`, from one walk of its children. */
function placesIn(list: Element, into: Map<Element, number>) {
  Array.prototype.forEach.call(list.children, (child: Element, i: number) => into.set(child, i));
}

/** The gap a flex or grid parent puts between its children, in px (0 for any other layout). */
function gapOf(parent: Element | null): number {
  return parent ? parseFloat(getComputedStyle(parent).rowGap) || 0 : 0;
}

/**
 * Called while a `PlateScope` renders: opens a pass, noting where every tracked plate, its list and every group sheet
 * stand, before React touches the page. A render that is cut short and restarted keeps the pass it opened.
 */
export function notePlateRender() {
  if (typeof window === "undefined" || tracked.size === 0) return;
  const now = performance.now();
  if (pass && now - pass.openedAt < PASS_MAX_AGE_MS) return;
  if (reducedMotion()) return;
  const before = new Map<HTMLElement, Before>();
  const lists = new Map<Element, PageBox>();
  const places = new Map<Element, number>();
  const panelOfList = new Map<Element, Element | null>();
  for (const el of tracked.keys()) {
    if (!el.isConnected) continue;
    const list = el.parentElement;
    if (list && !lists.has(list)) {
      lists.set(list, pageBox(list));
      placesIn(list, places);
      panelOfList.set(list, list.closest(PLATE_PANEL));
    }
    before.set(el, { box: pageBox(el), list, index: places.get(el) ?? -1, panel: list ? (panelOfList.get(list) ?? null) : null });
  }
  // Every sheet on the page, with plates or not (a closed group's), so only a sheet that wasn't there counts as opening.
  const panels = new Map<Element, PanelBefore>();
  for (const panel of document.querySelectorAll(PLATE_PANEL)) {
    const style = getComputedStyle(panel);
    const followers: Element[] = [];
    for (let n = panel.nextElementSibling; n; n = n.nextElementSibling) followers.push(n);
    panels.set(panel, {
      height: panel.getBoundingClientRect().height,
      marginTop: style.marginTop,
      marginBottom: style.marginBottom,
      parent: panel.parentElement,
      followers,
    });
  }
  pass = { openedAt: now, before, lists, panels, changed: new Set(), emptied: new Set() };
}

/** A plate in a `PlateScope` came onto the page. */
export function trackPlate(el: HTMLElement, scope: PlateScopeState) {
  tracked.set(el, scope);
  if (pass && el.parentElement) pass.changed.add(el.parentElement);
}

/** A plate in a `PlateScope` is leaving the page (or React is only rehearsing that, in development). */
export function untrackPlate(el: HTMLElement) {
  const scope = tracked.get(el);
  tracked.delete(el);
  const before = pass?.before.get(el);
  if (!pass || !scope || !before) return;
  if (before.list) pass.changed.add(before.list);
  // A closed group's or the image view's plates simply go; only a filter's leave a sheet to fold.
  if (before.panel && scope.allowsExit()) pass.emptied.add(before.panel);
}

/** Plates are erasing: everything moving holds where it is until they are gone. Pair with `releasePlateMotion`. */
export function holdPlateMotion() {
  holds += 1;
  if (holds === 1) for (const a of [...moving, ...folding]) a.pause();
  updateBusy();
}

export function releasePlateMotion() {
  holds = Math.max(0, holds - 1);
  if (holds === 0) for (const a of [...moving, ...folding]) a.play();
  updateBusy();
}

/**
 * Called from a `PlateScope`'s layout effect: settles the open pass once this commit's layout effects are all done
 * (every plate tracked or untracked), before the browser paints.
 */
export function settlePlateMotion() {
  if (!pass || settling) return;
  settling = true;
  queueMicrotask(() => {
    settling = false;
    settle();
  });
}

/** Eases `el` from `from` to `to`; held while plates erase. */
function ease(el: Element, from: Keyframe, to: Keyframe, into: Set<Animation>): Animation {
  const animation = el.animate([from, to], { duration: SLIDE_MS, easing: SLIDE_EASE });
  into.add(animation);
  const forget = () => {
    into.delete(animation);
    updateBusy();
  };
  animation.addEventListener("finish", forget);
  animation.addEventListener("cancel", forget);
  if (holds > 0) animation.pause();
  updateBusy();
  return animation;
}

/** Eases a sheet open, remembering it until it is fully open. */
function open(panel: Element, from: Keyframe, to: Keyframe) {
  opening.add(panel);
  ease(panel, from, to, moving).addEventListener("finish", () => opening.delete(panel));
}

/** A stand-in for a group's sheet a filter emptied: its heading and paper, folding away where the sheet stood. */
function foldAway(panel: Element, before: PanelBefore) {
  const parent = before.parent;
  if (!parent?.isConnected) return;
  const copy = panel.cloneNode(true) as HTMLElement;
  // Its plates were all erased before the list changed shape.
  copy.querySelectorAll("li").forEach((li) => li.querySelector("[data-ink-name]") && li.remove());
  for (const n of [copy, ...copy.querySelectorAll(STAND_IN_STRIPPED.map((a) => `[${a}]`).join(","))]) {
    for (const attribute of STAND_IN_STRIPPED) n.removeAttribute(attribute);
  }
  copy.style.margin = "0";
  copy.style.height = `${before.height}px`;
  const wrap = document.createElement("div");
  wrap.setAttribute("aria-hidden", "true");
  wrap.inert = true;
  wrap.append(copy);
  parent.insertBefore(wrap, before.followers.find((f) => f.isConnected && f.parentElement === parent) ?? null);
  // Folds to nothing, taking its share of the parent's gap with it, so the sheets below close up without a jump.
  const fold = ease(
    wrap,
    { height: `${before.height}px`, marginTop: before.marginTop, marginBottom: before.marginBottom, opacity: 1, overflow: "clip" },
    { height: "0px", marginTop: `${-gapOf(parent)}px`, marginBottom: "0px", opacity: 0, overflow: "clip" },
    folding,
  );
  const remove = () => wrap.remove();
  fold.addEventListener("finish", remove);
  fold.addEventListener("cancel", remove);
}

/** After the commit: ease every list that changed shape from where it stood (or was, mid-move) to where it now is. */
function settle() {
  const p = pass;
  pass = null;
  if (!p || performance.now() - p.openedAt > PASS_MAX_AGE_MS) return;

  const stayed = [...p.before].filter(([el, b]) => el.isConnected && tracked.has(el) && el.parentElement === b.list);
  const placesNow = new Map<Element, number>();
  for (const list of new Set(stayed.map(([, b]) => b.list))) if (list) placesIn(list, placesNow);
  for (const [el, b] of stayed) if (b.list && placesNow.get(el) !== b.index) p.changed.add(b.list);
  const emptied = [...p.emptied].filter((panel) => !panel.isConnected);
  const opened = new Set<Element>();
  for (const list of p.changed) {
    const panel = list.isConnected ? list.closest(PLATE_PANEL) : null;
    if (panel && !p.panels.has(panel)) opened.add(panel);
  }
  for (const panel of [...opening]) if (!panel.isConnected) opening.delete(panel);
  const reopening = [...opening].filter((panel) => p.panels.has(panel) && !opened.has(panel));
  if (p.changed.size === 0 && emptied.length === 0 && reopening.length === 0) return;

  // The moves in flight stop here; the snapshot caught where they had got to, and the new ones start from there.
  for (const a of [...moving]) a.cancel();

  const listsNow = new Map<Element, PageBox>();
  const boxOfList = (list: Element) => {
    let box = listsNow.get(list);
    if (!box) {
      box = pageBox(list);
      listsNow.set(list, box);
    }
    return box;
  };
  const slides: { el: HTMLElement; dx: number; dy: number }[] = [];
  for (const [el, b] of stayed) {
    const list = b.list;
    const listBefore = list ? p.lists.get(list) : undefined;
    if (!list || !listBefore || !p.changed.has(list)) continue;
    // Measured against the list, so a list that moved with its sheet carries its plates along without a slide.
    const now = pageBox(el);
    const listNow = boxOfList(list);
    const dx = b.box.left - listBefore.left - (now.left - listNow.left);
    const dy = b.box.top - listBefore.top - (now.top - listNow.top);
    if (Math.abs(dx) + Math.abs(dy) >= MIN_MOVE_PX) slides.push({ el, dx, dy });
  }
  const resized: { list: Element; from: number; to: number }[] = [];
  for (const [list, box] of p.lists) {
    if (list.isConnected && p.changed.has(list)) resized.push({ list, from: box.height, to: boxOfList(list).height });
  }
  const opens = [...opened].map((panel) => {
    const { paddingTop, paddingBottom, marginTop } = getComputedStyle(panel);
    return { panel, height: panel.getBoundingClientRect().height, paddingTop, paddingBottom, marginTop, gap: gapOf(panel.parentElement) };
  });
  const reopens = reopening.map((panel) => ({ panel, from: p.panels.get(panel)!.height, to: panel.getBoundingClientRect().height }));

  for (const panel of emptied) {
    const before = p.panels.get(panel);
    if (before) foldAway(panel, before);
  }
  for (const { list, from, to } of resized) {
    if (Math.abs(from - to) < MIN_MOVE_PX) continue;
    ease(list, { height: `${from}px`, overflow: "clip" }, { height: `${to}px`, overflow: "clip" }, moving);
  }
  for (const { panel, height, paddingTop, paddingBottom, marginTop, gap } of opens) {
    open(
      panel,
      { height: "0px", paddingTop: "0px", paddingBottom: "0px", marginTop: `${-gap}px`, opacity: 0, overflow: "clip" },
      { height: `${height}px`, paddingTop, paddingBottom, marginTop, opacity: 1, overflow: "clip" },
    );
  }
  for (const { panel, from, to } of reopens) {
    if (Math.abs(from - to) < MIN_MOVE_PX) opening.delete(panel);
    else open(panel, { height: `${from}px`, overflow: "clip" }, { height: `${to}px`, overflow: "clip" });
  }
  for (const { el, dx, dy } of slides) ease(el, { transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }, moving);
}
