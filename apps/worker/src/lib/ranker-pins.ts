/**
 * Features held at zero in an exported ranker row (`eval:ranker --without`): which columns the flag names, and a fit over
 * the remaining columns widened back to the row's full feature list. Pure, so it runs without a database.
 */

/** A pinned feature adds nothing to the score: weight 0, and the neutral scaler (mean 0, scale 1). */
export const PINNED_WEIGHT = 0;
export const PINNED_MEAN = 0;
export const PINNED_SCALE = 1;

/** The columns (in `features`, ascending, no repeats) a `--without "a,b"` value names; unknown or empty names are errors. */
export function parsePinned(text: string, features: readonly string[]): number[] {
  const names = text.split(',').map((n) => n.trim());
  if (names.some((n) => n === '')) throw new Error(`--without takes feature names separated by commas; got "${text}".`);
  const unknown = names.filter((n) => !features.includes(n));
  if (unknown.length > 0)
    throw new Error(`--without: unknown feature ${unknown.map((n) => `"${n}"`).join(', ')}. Features: ${features.join(', ')}.`);
  const columns = [...new Set(names.map((n) => features.indexOf(n)))].sort((a, b) => a - b);
  if (columns.length === features.length) throw new Error('--without cannot pin every feature.');
  return columns;
}

/** The columns left in the solve once `pinned` are dropped. */
export const keptColumns = (dims: number, pinned: readonly number[]): number[] =>
  Array.from({ length: dims }, (_, j) => j).filter((j) => !pinned.includes(j));

/** The pinned features' names as they read in an arm name or report. */
export const pinnedNames = (features: readonly string[], pinned: readonly number[]): string => pinned.map((j) => features[j]).join(', ');

/** The arm's name, built from the pinned features. */
export const pinnedArmName = (features: readonly string[], pinned: readonly number[]): string =>
  `app v2 refit without ${pinnedNames(features, pinned)}`;

/** A file-name part for the pinned features: "new card" gives "new-card". */
export const pinnedSlug = (features: readonly string[], pinned: readonly number[]): string =>
  pinnedNames(features, pinned)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/**
 * A fit over `kept` columns widened to all `dims`: the kept columns take the fitted values in place, every other one gets
 * weight 0, mean 0 and scale 1.
 */
export function widenFit(
  dims: number,
  kept: readonly number[],
  fit: { weights: ArrayLike<number>; mean: ArrayLike<number>; scale: ArrayLike<number> },
): { weights: number[]; mean: number[]; scale: number[] } {
  const weights = Array.from({ length: dims }, () => PINNED_WEIGHT);
  const mean = Array.from({ length: dims }, () => PINNED_MEAN);
  const scale = Array.from({ length: dims }, () => PINNED_SCALE);
  kept.forEach((column, j) => {
    weights[column] = fit.weights[j] ?? PINNED_WEIGHT;
    mean[column] = fit.mean[j] ?? PINNED_MEAN;
    scale[column] = fit.scale[j] ?? PINNED_SCALE;
  });
  return { weights, mean, scale };
}
