import { describe, expect, it } from 'vitest';
import {
  NO_BUILT_DECK,
  awaitsBuild,
  builtDeckReducer,
  builtDeckView,
  builtRequest,
  howToTake,
  readyBuild,
  takeSettled,
  wantsBuiltAddress,
  type BuiltDeck,
  type BuiltDeckAction,
  type BuiltDeckAsk,
  type BuiltDeckView,
  type TakenBuild,
} from './built-deck';

interface Build {
  request: string;
  cards: string;
}
type State = BuiltDeck<string, Build>;

const deck = (request: string, cards = request): Build => ({ request, cards });
const run = (state: State, ...actions: BuiltDeckAction<string, Build>[]) => actions.reduce<State>(builtDeckReducer, state);

const building = run(NO_BUILT_DECK, { type: 'asked', request: 'bears' });
const bears = deck('bears');
const ready = run(building, { type: 'built', asked: building.asked, build: bears });
const parked = run(ready, { type: 'parked' });
const failed = run(building, { type: 'failed', asked: building.asked, message: 'No.' });
const left = run(ready, { type: 'left' });

describe('the built deck', () => {
  it('is asked for, then ready on its page, not seen before', () => {
    expect(building).toMatchObject({ status: 'building', request: 'bears' });
    expect(ready).toMatchObject({ status: 'ready', build: bears, parked: false, seen: false });
    expect(readyBuild(ready)).toBe(bears);
    expect(readyBuild(building)).toBeNull();
  });

  it('keeps the request of a build that failed, to try it again', () => {
    expect(failed).toMatchObject({ status: 'failed', message: 'No.' });
    expect(builtRequest(failed)).toBe('bears');
    expect(run(failed, { type: 'asked', request: 'bears' }).status).toBe('building');
  });

  it('says what the build on hand was asked for', () => {
    expect([NO_BUILT_DECK as State, building, ready, left].map((state) => builtRequest(state))).toEqual([null, 'bears', 'bears', null]);
  });

  it("drops an older build's answer once a newer one was asked for", () => {
    const newer = run(building, { type: 'asked', request: 'wolves' });
    expect(awaitsBuild(newer, building.asked)).toBe(false);
    expect(run(newer, { type: 'built', asked: building.asked, build: bears })).toBe(newer);
    expect(run(newer, { type: 'failed', asked: building.asked, message: 'No.' })).toBe(newer);
    const landed = run(newer, { type: 'built', asked: newer.asked, build: deck('wolves') });
    expect(readyBuild(landed)?.request).toBe('wolves');
    expect(run(landed, { type: 'built', asked: building.asked, build: bears })).toBe(landed);
  });

  it('drops the answer to a build that was left, or that a kept one replaced, even with another asked for since', () => {
    const gone = run(building, { type: 'left' });
    expect(run(gone, { type: 'built', asked: building.asked, build: bears })).toBe(gone);
    const again = run(gone, { type: 'addressCleared' }, { type: 'asked', request: 'wolves' });
    expect(run(again, { type: 'built', asked: building.asked, build: bears })).toBe(again);
    const restored = run(building, { type: 'restored', build: deck('wolves') });
    expect(run(restored, { type: 'built', asked: building.asked, build: bears })).toBe(restored);
  });

  it('is seen once brought back or left for its round, until a new build', () => {
    expect(run(NO_BUILT_DECK, { type: 'restored', build: bears })).toMatchObject({ status: 'ready', parked: false, seen: true });
    expect(parked).toMatchObject({ parked: true, seen: true });
    const again = run(parked, { type: 'asked', request: 'bears' });
    expect(run(again, { type: 'built', asked: again.asked, build: bears })).toMatchObject({ parked: false, seen: false });
  });

  it("takes Fix Now's cards as a deck not seen before, and stays behind its round", () => {
    const fixed = deck('bears', 'more bears');
    expect(run(parked, { type: 'improved', build: fixed })).toMatchObject({ build: fixed, parked: true, seen: false });
    expect(run(building, { type: 'improved', build: fixed })).toBe(building);
  });

  it('takes an answer without coming back from behind its round', () => {
    const answered = deck('bears, no lands');
    expect(run(parked, { type: 'answered', build: answered })).toMatchObject({ build: answered, parked: true, seen: true });
    expect(run(building, { type: 'answered', build: answered })).toBe(building);
  });

  it('keeps the very same build while it only moves behind its round', () => {
    expect(readyBuild(parked)).toBe(bears);
  });

  it('has only a ready deck to park', () => {
    for (const state of [NO_BUILT_DECK as State, building, failed, left]) expect(run(state, { type: 'parked' })).toBe(state);
  });
});

describe('the built deck against the address', () => {
  const states: Record<string, State> = { none: NO_BUILT_DECK, left, building, failed, ready, parked };
  const cases: [keyof typeof states, BuiltDeckAsk, BuiltDeckView][] = [
    ['none', null, 'away'],
    ['none', 'kept', 'restoring'],
    ['none', 'new', 'starting'],
    ['left', null, 'away'],
    ['left', 'kept', 'away'],
    ['left', 'new', 'away'],
    ['building', null, 'shown'],
    ['building', 'kept', 'shown'],
    ['building', 'new', 'shown'],
    ['failed', null, 'shown'],
    ['failed', 'new', 'shown'],
    ['ready', null, 'shown'],
    ['ready', 'kept', 'shown'],
    ['parked', null, 'away'],
    ['parked', 'new', 'away'],
    ['parked', 'kept', 'shown'],
  ];
  it.each(cases)('%s, asked for %s: %s', (state, asks, view) => {
    expect(builtDeckView(states[state]!, asks)).toBe(view);
  });

  it('takes its address once ready, and not again from behind its round', () => {
    expect(wantsBuiltAddress(ready, null)).toBe(true);
    expect(wantsBuiltAddress(ready, 'new')).toBe(true);
    expect(wantsBuiltAddress(ready, 'kept')).toBe(false);
    expect(wantsBuiltAddress(parked, null)).toBe(false);
    expect(wantsBuiltAddress(building, null)).toBe(false);
  });

  it('comes back at its address again once the address it was left at is gone', () => {
    const cleared = run(left, { type: 'addressCleared' });
    expect(builtDeckView(cleared, 'kept')).toBe('restoring');
    for (const state of [building, ready, parked, failed]) expect(run(state, { type: 'addressCleared' })).toBe(state);
  });
});

describe("taking the built deck into the tool's round", () => {
  type Taken = TakenBuild<Build, string>;
  const wolves = deck('wolves');
  const untaken: Taken = { status: 'untaken' };
  const reading: Taken = { status: 'reading', build: bears, read: 'the reading' };
  const taken = takeSettled(reading, bears, true);

  it('reads a build once: a second taker waits for the reading under way', () => {
    expect(howToTake(untaken, bears, false)).toBe('read');
    expect(howToTake(reading, bears, false)).toBe('join');
    expect(howToTake(reading, wolves, false)).toBe('read');
  });

  it('goes back to the round of an unchanged build, and reads a changed one again', () => {
    expect(taken).toEqual({ status: 'taken', build: bears });
    expect(howToTake(taken, bears, true)).toBe('keep');
    expect(howToTake(taken, bears, false)).toBe('read');
    // The same cards with another answer are another build.
    expect(howToTake(taken, { ...bears }, true)).toBe('read');
  });

  it('forgets a reading that failed, and nothing for one that was replaced', () => {
    expect(takeSettled(reading, bears, false)).toEqual(untaken);
    expect(takeSettled(reading, wolves, false)).toBe(reading);
    expect(takeSettled(taken, bears, false)).toBe(taken);
  });
});
