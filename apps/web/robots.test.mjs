// Which bots robots.txt keeps off which pages. Run with tsx, as admin.test.mjs is: `robots.ts` is TypeScript.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import robotsModule from "./src/app/robots.ts";

const robots = robotsModule.default ?? robotsModule;

/** What the group a bot follows bars: the one naming it, or `*`. */
function barred(bot) {
  const rules = [robots().rules].flat();
  const names = (rule) => [rule.userAgent ?? "*"].flat();
  const group = rules.find((rule) => names(rule).includes(bot)) ?? rules.find((rule) => names(rule).includes("*"));
  return [group.disallow ?? []].flat();
}

describe("robots.txt", () => {
  it("keeps every bot but the search engines off the feedback form", () => {
    for (const bot of ["ExaSearchBot", "GPTBot", "SemrushBot", "SERankingBacklinksBot"]) assert.ok(barred(bot).includes("/feedback"), bot);
    for (const bot of ["Googlebot", "Bingbot"]) assert.ok(!barred(bot).includes("/feedback"), bot);
  });

  it("keeps the API closed to every group that may read pages", () => {
    for (const bot of ["*", "Googlebot", "Bingbot", "SERankingBacklinksBot"]) assert.ok(barred(bot).includes("/api/"), bot);
  });
});
