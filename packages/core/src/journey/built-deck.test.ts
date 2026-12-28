import { describe, expect, it } from 'vitest';
import { NO_BUILT_PAGE, builtDeckOn, builtPageReducer, builtRequest, readyBuild, type BuiltPage, type BuiltPageAction } from './built-deck';

interface Build {
  request: string;
}
type Page = BuiltPage<string>;

const run = (page: Page, ...actions: BuiltPageAction<string>[]) => actions.reduce<Page>(builtPageReducer, page);

const bears: Build = { request: 'bears' };
const building = run(NO_BUILT_PAGE, { type: 'asked', request: 'bears' });
const ready = run(building, { type: 'built' });
const seen = run(ready, { type: 'wentOn' });
const failed = run(building, { type: 'failed', message: 'No.' });

describe('the built page', () => {
  it('is asked for, then ready, not seen before', () => {
    expect(building).toEqual({ status: 'building', request: 'bears' });
    expect(ready).toEqual({ status: 'ready', seen: false });
  });

  it('keeps the request of a build that failed, to try it again', () => {
    expect(failed).toEqual({ status: 'failed', request: 'bears', message: 'No.' });
    expect(run(failed, { type: 'asked', request: 'bears' }).status).toBe('building');
  });

  it('is seen once brought back or left for its round, until a new build', () => {
    expect(run(NO_BUILT_PAGE, { type: 'restored' })).toEqual({ status: 'ready', seen: true });
    expect(seen).toEqual({ status: 'ready', seen: true });
    expect(run(seen, { type: 'asked', request: 'bears' }, { type: 'built' })).toEqual({ status: 'ready', seen: false });
  });

  it("takes Fix Now's cards as a deck not seen before", () => {
    expect(run(seen, { type: 'improved' })).toEqual({ status: 'ready', seen: false });
    expect(run(building, { type: 'improved' })).toBe(building);
  });

  it('has only a build on its way to end, and a ready deck to go on from', () => {
    for (const page of [NO_BUILT_PAGE as Page, failed]) {
      expect(run(page, { type: 'built' })).toBe(page);
      expect(run(page, { type: 'failed', message: 'No.' })).toBe(page);
      expect(run(page, { type: 'wentOn' })).toBe(page);
    }
  });
});

describe('the page with its deck', () => {
  it('shows the very same build once it was seen', () => {
    expect(readyBuild(builtDeckOn(ready, bears))).toBe(bears);
    expect(readyBuild(builtDeckOn(seen, bears))).toBe(bears);
    expect(readyBuild(builtDeckOn(building, bears))).toBeNull();
  });

  it('says what the build on hand was asked for, not what the one it replaces was', () => {
    const wolves = { request: 'wolves' };
    const requests = [NO_BUILT_PAGE as Page, building, failed, ready].map((page) => builtRequest(builtDeckOn(page, wolves)));
    expect(requests).toEqual([null, 'bears', 'bears', 'wolves']);
  });

  it('has nothing to show once its draft is gone', () => {
    expect(builtDeckOn<string, Build>(seen, null)).toBe(NO_BUILT_PAGE);
  });
});
