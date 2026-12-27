// Tests for scripts/check-docs.mjs (node --test): each finding's hit, and the text that must stay quiet.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CHECKED_DOCS, DOC_BUDGETS, checkDoc } from "./check-docs.mjs";

const repo = {
  files: new Set(["docs/styleguide.md", "apps/web/src/lib/constants.ts", "apps/web/src/components/ui/tip.tsx"]),
  names: new Set(["usePricedCards", "priceAt", "app_config"]),
  scripts: { "@mtg/web": new Set(["smoke"]) },
  jobs: new Set(["sync:tags"]),
};
const rules = (text, budget) => checkDoc("docs/x.md", text, repo, budget).map((finding) => finding.rule);

describe("checkDoc", () => {
  it("flags a path, a name, a link, a script and a job that don't exist", () => {
    assert.deepEqual(rules("see `lib/gone.ts`"), ["doc-path"]);
    assert.deepEqual(rules("call `useGone()`"), ["doc-name"]);
    assert.deepEqual(rules("[x](../apps/web/src/gone.tsx)"), ["doc-link"]);
    assert.deepEqual(rules("yarn workspace @mtg/web gone"), ["doc-script"]);
    assert.deepEqual(rules("run `cli sync:gone`"), ["doc-job"]);
  });

  it("stays quiet on what exists, plain words, web links and code blocks", () => {
    assert.deepEqual(rules("`lib/constants.ts`, `usePricedCards()`, `app_config`, `outline`, `gap-2`"), []);
    assert.deepEqual(rules("[guide](styleguide.md) [ui](../apps/web/src/components/ui/) [site](https://example.com)"), []);
    assert.deepEqual(rules("yarn workspace @mtg/web smoke\nyarn workspace @mtg/web tsx a.ts\n`cli:hosted sync:tags`"), []);
    assert.deepEqual(rules("```sh\necho `made_up_name`\n```"), []);
  });

  it("checks the docs read on demand too, without a budget", () => {
    for (const path of ["docs/architecture.md", "docs/styleguide.md"]) {
      assert.ok(CHECKED_DOCS.includes(path), path);
      assert.equal(DOC_BUDGETS[path], undefined, path);
      assert.deepEqual(
        checkDoc(path, "x ".repeat(100_000) + "`useGone()`", repo).map((finding) => finding.rule),
        ["doc-name"],
      );
    }
    for (const path of Object.keys(DOC_BUDGETS)) assert.ok(CHECKED_DOCS.includes(path), path);
  });

  it("flags provenance and a doc over its budget", () => {
    assert.deepEqual(rules("One total per cart (owner, 2026-12-26)."), ["doc-provenance"]);
    assert.deepEqual(rules("Prices as of 2026-12-26."), []);
    assert.deepEqual(rules("12345", 4), ["doc-budget"]);
    assert.deepEqual(rules("1234", 4), []);
  });
});
