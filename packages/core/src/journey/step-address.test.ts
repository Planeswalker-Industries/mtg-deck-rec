import { describe, expect, it } from 'vitest';
import { JOURNEY_PHASES, type JourneyPhase } from './journey';
import { addressedPhase, stepName } from './step-address';

const FULL: readonly JourneyPhase[] = ['fix', 'replace', 'review'];
const SHORT: readonly JourneyPhase[] = ['add', ...FULL];
const LONG: readonly JourneyPhase[] = ['cut', ...FULL];
const at = (phase: JourneyPhase, phases = FULL, reached = phase) => ({ phase, reached, phases });
const any = () => true;
const none = () => false;

it('names the steps as the screen does', () => {
  expect(JOURNEY_PHASES.map(stepName)).toEqual(['add', 'cut', 'review', 'swap', 'finish']);
});

describe('the step an address means', () => {
  it('is the one it names, earlier or later', () => {
    expect(addressedPhase('review', at('replace'), any)).toBe('fix');
    expect(addressedPhase('swap', at('fix'), any)).toBe('replace');
    expect(addressedPhase('finish', at('fix'), any)).toBe('review');
  });

  it("is the round's own without a name, or with one that is no step's", () => {
    // `fix` and `replace` are ids, not names.
    for (const name of [null, '', 'fix', 'replace', 'Swap', 'constructor']) expect(addressedPhase(name, at('review'), any)).toBe('review');
  });

  it("is the round's own for a step it doesn't run", () => {
    expect(addressedPhase('add', at('fix'), any)).toBe('fix');
    expect(addressedPhase('cut', at('fix', SHORT), any)).toBe('fix');
  });

  it("is the round's own for a step it may not open", () => {
    expect(addressedPhase('swap', at('fix'), none)).toBe('fix');
    // Its own needs no leave.
    expect(addressedPhase('review', at('fix'), none)).toBe('fix');
  });

  it("is the round's own past Add or Cut, until the player has gone past it", () => {
    expect(addressedPhase('review', at('add', SHORT), any)).toBe('add');
    expect(addressedPhase('review', at('cut', LONG), any)).toBe('cut');
    expect(addressedPhase('review', at('add', SHORT, 'fix'), any)).toBe('fix');
    expect(addressedPhase('finish', at('cut', LONG, 'replace'), any)).toBe('cut');
    expect(addressedPhase('cut', at('fix', LONG), any)).toBe('cut');
  });
});
