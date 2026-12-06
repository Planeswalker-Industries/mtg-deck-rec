/** Small formatting helpers the admin screens share. */

/** Seconds in each step of `ago`, and that step's letter: a minute, an hour, a day, a year. */
const AGO_STEPS: readonly [number, string][] = [
  [60, "m"],
  [60, "h"],
  [24, "d"],
  [365, "y"],
];
const MS_PER_SECOND = 1000;

/** How long since a moment, in its largest whole unit ("3h"). */
export function elapsed(iso: string): string {
  let value = Math.max(0, (Date.now() - new Date(iso).getTime()) / MS_PER_SECOND);
  let unit = "s";
  for (const [size, next] of AGO_STEPS) {
    if (value < size) break;
    value /= size;
    unit = next;
  }
  return `${Math.floor(value)}${unit}`;
}

/** How long ago a moment was, in its largest whole unit ("3h ago"); "never" for none. */
export function ago(iso: string | null): string {
  return iso ? `${elapsed(iso)} ago` : "never";
}

/**
 * Props for a React Admin number field whose figures should line up: with tabular figures a column of counts reads
 * down rather than across.
 */
export const tabular = { sx: { fontVariantNumeric: "tabular-nums" } } as const;
