// The tours' own rules (docs/styleguide.md, section 5), checked on `src/lib/tours.ts` itself. Runs with `node --test`
// (apps/web has no vitest), as this workspace's `yarn test`; Node strips the types.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TOUR_ID_PATTERN } from "../../packages/core/src/tours/ids.ts";
import { MAX_TOUR_STEPS, stepTargets, TOURS, tourTitle } from "./src/lib/tours.ts";

const RETIRED = ["journey", "finish", "collection", "fix", "save-deck"];

for (const [id, steps] of Object.entries(TOURS)) {
  test(`${id}: no path has more than ${MAX_TOUR_STEPS} steps`, () => {
    // Every step counted, optional ones too: a path shows each at most once, so none is longer than the list.
    assert.ok(steps.length >= 1 && steps.length <= MAX_TOUR_STEPS, `${id} has ${steps.length} steps`);
  });

  test(`${id}: opens on a centred welcome, then lights an area at a time`, () => {
    const [first, ...rest] = steps;
    assert.equal(first.centred, true, `${id} must open on a welcome in the middle of the screen, lighting nothing`);
    assert.equal(first.prompt, "read");
    assert.ok(first.text.trim(), `${id}'s welcome has no words`);
    for (const step of rest) {
      assert.ok(!step.centred, `${id} has a second centred step`);
      for (const { target, text } of stepTargets(step)) assert.ok(target && text.trim(), `${id} has an empty step`);
    }
  });

  test(`${id}: its id fits the account and is not a retired one`, () => {
    assert.match(id, TOUR_ID_PATTERN);
    assert.ok(tourTitle(id), `${id} has no chapter name`);
    assert.ok(!RETIRED.includes(id), `${id} was retired: players who saw the old tour would never see a new one`);
  });
}
