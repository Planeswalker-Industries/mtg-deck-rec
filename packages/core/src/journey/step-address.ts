import { phaseIndex, type JourneyPhase } from './journey';

/** The steps as the round's address names them: by their names on screen, which cross the phase ids. */
const STEP_NAMES: Record<JourneyPhase, string> = { add: 'add', cut: 'cut', fix: 'review', replace: 'swap', review: 'finish' };

export const stepName = (phase: JourneyPhase): string => STEP_NAMES[phase];

/** Where a round stands, for an address that names one of its steps. */
export interface AddressedRound {
  phase: JourneyPhase;
  /** The furthest step it has opened. */
  reached: JourneyPhase;
  /** The steps it runs. */
  phases: readonly JourneyPhase[];
}

/**
 * The step an address means for a round: the one it names, or else the round's own, when the round doesn't run that step or
 * may not open it now (`canOpen`). An address never takes the player past Add or Cut for the first time: that asks about a
 * short deck, or takes the marked cuts, which is for their own Next.
 */
export function addressedPhase(
  name: string | null,
  { phase, reached, phases }: AddressedRound,
  canOpen: (phase: JourneyPhase) => boolean,
): JourneyPhase {
  const named = phases.find((p) => STEP_NAMES[p] === name);
  if (named === undefined || named === phase) return phase;
  const isFirstTimePast = (phase === 'add' || phase === 'cut') && phaseIndex(named) > phaseIndex(reached);
  return !isFirstTimePast && canOpen(named) ? named : phase;
}
