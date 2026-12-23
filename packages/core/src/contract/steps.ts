/**
 * The steps from a collection to a saved deck that the site counts (v59), in the order a player meets them;
 * `collection_returned` is a later visit. Counted as sessions per UTC day, never per player. `step_counts.step`'s
 * check holds the same list (the player-steps mirror in scripts/check-rules.mjs).
 */
export const PLAYER_STEPS = [
  'discover_opened',
  'import_started',
  'import_succeeded',
  'matches_viewed',
  'commander_selected',
  'build_finished',
  'deck_saved',
  'collection_returned',
] as const;

export type PlayerStep = (typeof PLAYER_STEPS)[number];

/** One step a browser session reached. */
export interface StepCount {
  step: PlayerStep;
  /** The step belongs to a build whose commander was picked from Discover. */
  fromDiscovery: boolean;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Whether `now` falls on a later UTC day than `then` (both epoch milliseconds): what makes a visit a return. */
export const isLaterUtcDay = (then: number, now: number): boolean => Math.floor(now / MS_PER_DAY) > Math.floor(then / MS_PER_DAY);
