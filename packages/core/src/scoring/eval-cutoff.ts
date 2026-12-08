import { monthIndex } from './learned-adds';

/**
 * Which cards an offline evaluation lets a deck pick (T120): only those it could have run at its last edit. A card
 * printed later was never passed over, so fitting on it as a miss teaches a penalty on new cards. Fitting and grading
 * only: the app offers every legal card to any deck, however old.
 */

/**
 * Months before its release that a card can already sit in a deck: sets are previewed for about four weeks, and 90% of
 * the deck cards printed after their deck's month (2026-12-08 snapshot) came out the month after it.
 */
export const PREVIEW_MONTHS = 1;

/** Whether a deck last edited in `deckMonth` ('YYYY-MM') could have run a card first printed in `releaseMonth`. */
export function couldHaveRun(releaseMonth: string | null, deckMonth: string): boolean {
  return releaseMonth === null || monthIndex(releaseMonth) - monthIndex(deckMonth) <= PREVIEW_MONTHS;
}
