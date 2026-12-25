/**
 * The steps from a collection to a saved deck that the site counts (v59), in the order a player meets them;
 * `collection_returned` is a later visit. The last four are Game Night's: a host deals a table and saves it, and a guest
 * (never the host while signed in) opens its link and picks a deck. Counted as sessions per UTC day, never per player. `step_counts.step`'s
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
  'game_night_dealt',
  'game_night_saved',
  'game_night_opened',
  'seat_picked',
] as const;

export type PlayerStep = (typeof PLAYER_STEPS)[number];

/** One step a browser session reached. */
export interface StepCount {
  step: PlayerStep;
  /** The step belongs to a build whose commander was picked from Discover. */
  fromDiscovery: boolean;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
/** UTC days turn over in an American evening, so a visit is a return only half a day on: the same sitting never is. */
const RETURN_GAP_MS = MS_PER_DAY / 2;

/** Whether a visit at `now` is a return to what was done at `then` (epoch milliseconds): a later UTC day, half a day on. */
export const isReturnVisit = (then: number, now: number): boolean =>
  now - then >= RETURN_GAP_MS && Math.floor(now / MS_PER_DAY) > Math.floor(then / MS_PER_DAY);
