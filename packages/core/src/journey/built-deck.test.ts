import { describe, expect, it } from 'vitest';
import {
  NO_BUILT_PAGE,
  builtDeckOn,
  builtDeckView,
  builtPageReducer,
  builtRequest,
  readyBuild,
  wantsBuiltAddress,
  type BuiltDeck,
  type BuiltDeckAsk,
  type BuiltDeckView,
  type BuiltPage,
  type BuiltPageAction,
} from './built-deck';

interface Build {
  request: string;
}
type Page = BuiltPage<string>;

const run = (page: Page, ...actions: BuiltPageAction<string>[]) => actions.reduce<Page>(builtPageReducer, page);

const bears: Build = { request: 'bears' };
const building = run(NO_BUILT_PAGE, { type: 'asked', request: 'bears' });
const ready = run(building, { type: 'built' });
const parked = run(ready, { type: 'parked' });
const failed = run(building, { type: 'failed', message: 'No.' });
const left = run(ready, { type: 'left' });

describe('the built page', () => {
  it('is asked for, then ready, not seen before', () => {
    expect(building).toEqual({ status: 'building', request: 'bears' });
    expect(ready).toEqual({ status: 'ready', parked: false, seen: false });
  });

  it('keeps the request of a build that failed, to try it again', () => {
    expect(failed).toEqual({ status: 'failed', request: 'bears', message: 'No.' });
    expect(run(failed, { type: 'asked', request: 'bears' }).status).toBe('building');
  });

  it('is seen once brought back or left for its round, until a new build', () => {
    expect(run(NO_BUILT_PAGE, { type: 'restored' })).toEqual({ status: 'ready', parked: false, seen: true });
    expect(parked).toMatchObject({ parked: true, seen: true });
    expect(run(parked, { type: 'asked', request: 'bears' }, { type: 'built' })).toMatchObject({ parked: false, seen: false });
  });

  it("takes Fix Now's cards as a deck not seen before, and stays behind its round", () => {
    expect(run(parked, { type: 'improved' })).toMatchObject({ parked: true, seen: false });
    expect(run(building, { type: 'improved' })).toBe(building);
  });

  it('has only a build on its way to end, and a ready deck to park', () => {
    for (const page of [NO_BUILT_PAGE as Page, failed, left]) {
      expect(run(page, { type: 'built' })).toBe(page);
      expect(run(page, { type: 'failed', message: 'No.' })).toBe(page);
      expect(run(page, { type: 'parked' })).toBe(page);
    }
  });
});

describe('the page with its deck', () => {
  it('shows the very same build while it only moves behind its round', () => {
    expect(readyBuild(builtDeckOn(ready, bears))).toBe(bears);
    expect(readyBuild(builtDeckOn(parked, bears))).toBe(bears);
    expect(readyBuild(builtDeckOn(building, bears))).toBeNull();
  });

  it('says what the build on hand was asked for, not what the one it replaces was', () => {
    const wolves = { request: 'wolves' };
    const requests = [NO_BUILT_PAGE as Page, building, failed, left, ready].map((page) => builtRequest(builtDeckOn(page, wolves)));
    expect(requests).toEqual([null, 'bears', 'bears', null, 'wolves']);
  });

  it('has nothing to show once its draft is gone, and its address finds none', () => {
    const cleared = builtDeckOn<string, Build>(parked, null);
    expect(cleared).toBe(NO_BUILT_PAGE);
    expect(builtDeckView(cleared, 'kept')).toBe('restoring');
  });
});

describe('the built deck against the address', () => {
  const on = (page: Page): BuiltDeck<string, Build> => builtDeckOn(page, bears);
  const pages: Record<string, Page> = { none: NO_BUILT_PAGE, left, building, failed, ready, parked };
  const cases: [keyof typeof pages, BuiltDeckAsk, BuiltDeckView][] = [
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
    expect(builtDeckView(on(pages[state]!), asks)).toBe(view);
  });

  it('takes its address once ready, and not again from behind its round', () => {
    expect(wantsBuiltAddress(on(ready), null)).toBe(true);
    expect(wantsBuiltAddress(on(ready), 'new')).toBe(true);
    expect(wantsBuiltAddress(on(ready), 'kept')).toBe(false);
    expect(wantsBuiltAddress(on(parked), null)).toBe(false);
    expect(wantsBuiltAddress(on(building), null)).toBe(false);
  });

  it('comes back at its address again once the address it was left at is gone', () => {
    const cleared = run(left, { type: 'addressCleared' });
    expect(builtDeckView(on(cleared), 'kept')).toBe('restoring');
    for (const state of [building, ready, parked, failed]) expect(run(state, { type: 'addressCleared' })).toBe(state);
  });
});
