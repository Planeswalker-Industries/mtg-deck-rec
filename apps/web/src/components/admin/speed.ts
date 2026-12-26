const MS_PER_SECOND = 1000;

export const inMs = (ms: number) => (ms >= MS_PER_SECOND ? `${(ms / MS_PER_SECOND).toLocaleString()} s` : `${ms} ms`);

/**
 * A response time as the histogram knows it: the step it fell under. The last step has no bound of its own, so it reads
 * as more than the one before.
 */
export function timeInWords(ms: number, buckets: readonly number[]): string {
  return ms === buckets.at(-1) ? `over ${inMs(buckets.at(-2) ?? 0)}` : `under ${inMs(ms)}`;
}

/** "95% under 3 s": the time all but the slowest twentieth took. */
export const p95InWords = (ms: number, buckets: readonly number[]) => `95% ${timeInWords(ms, buckets)}`;
