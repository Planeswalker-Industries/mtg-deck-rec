import { stepTargets, type TourStep, type TourTarget } from "@/lib/tours";

/**
 * What the tours read off the page: a step's element by its `data-tour` id, and whether a layer the player opened
 * covers it. Shared by the provider (when a step can show) and the overlay (when to stand aside).
 */

/**
 * Layers drawn over the page: open dialogs and sheets, the enlarged card, the popped-out lists of menus and selects, and
 * a loading shuffle. A hover tip (`data-tip`) is not one: a mouse resting on a lit element opens it, and the tour would
 * hide until it left.
 */
const LAYERS =
  '[role="dialog"][data-state="open"]:not([data-tip]), [data-card-zoom], [data-shuffle], [data-radix-popper-content-wrapper]:not(:has([data-tip]))';

/**
 * A target's element: the first one laid out. A page can stamp one id twice when only one copy shows at a time (Deck
 * stats' docked bar on phones, its rail on desktop; the other is display: none).
 */
export const targetElement = (target: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-tour="${CSS.escape(target)}"]`)].find(
    (element) => element.getClientRects().length > 0,
  ) ?? null;

/** What a step says now and the element it lights: its own target, else the first stand-in on the page. A welcome lights none. */
export interface LiveTarget extends Partial<TourTarget> {
  text: string;
  element: HTMLElement | null;
}

export function liveTarget(step: TourStep): LiveTarget | null {
  if (step.centred) return { text: step.text, element: null };
  for (const candidate of stepTargets(step)) {
    const element = targetElement(candidate.target);
    if (element) return { ...candidate, element };
  }
  return null;
}

/** An optional step with nothing to light: passed over and not counted. */
export const passedOver = (step: TourStep): boolean => !step.centred && step.optional === true && liveTarget(step) === null;

/** Where a step stands among the ones this page can show, for the bubble's "2/3". */
export function stepPlace(steps: readonly TourStep[], index: number): { index: number; count: number } {
  const shown = steps.map((step, i) => i === index || !passedOver(step));
  return { index: shown.slice(0, index).filter(Boolean).length, count: shown.filter(Boolean).length };
}

/**
 * Whether an open layer that doesn't hold the element sits over the page (a dialog lets its own contents through). A
 * layer with no box is not on screen: a page the router keeps hidden (a collection left while still loading) holds its
 * loader in the document, and it must not hold every other page's tours. With no element (a welcome), any open layer
 * covers it.
 */
export const covered = (element: Element | null) =>
  [...document.querySelectorAll(LAYERS)].some(
    (layer) => layer.getClientRects().length > 0 && !(element !== null && layer.contains(element)),
  );

/** Whether a loading shuffle is on screen: what a step waits for may be behind it, however long the server takes. */
export const pageLoading = () => [...document.querySelectorAll("[data-shuffle]")].some((shuffle) => shuffle.getClientRects().length > 0);

/** A step can show once its element is on the page and nothing the player opened covers it. */
export function stepReady(step: TourStep): boolean {
  const live = liveTarget(step);
  return live !== null && !covered(live.element);
}
