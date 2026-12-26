import type { CardId } from "@mtg/core/contract";
import type { StatLine } from "@mtg/core/journey";
import { describe, expect, it } from "vitest";
import { EXAMPLE_MATCHES_SHOWN, exampleContext, exampleShortLines, previewCards } from "./discover-example";
import type { DiscoverExample } from "./server/discover-example";
import snapshot from "./server/discover-example.json";

const line = (key: string, group: StatLine["group"], value: number, target: number): StatLine => ({
  key,
  group,
  label: key,
  value,
  target,
  ok: value >= target,
  state: value >= target ? "ok" : "off",
  start: value,
});

describe("exampleContext", () => {
  it("asks what a collection build at the defaults asks", () => {
    expect(exampleContext([1 as CardId], [1 as CardId, 2 as CardId])).toMatchObject({
      deck: { commanders: [1], cards: [] },
      bracket: 3,
      ownershipMode: "only",
      ownership: { kind: "session", ownedCardIds: [1, 2] },
      budget: { cardCapUsd: 0, spendLeftUsd: 0 },
    });
  });
});

describe("exampleShortLines", () => {
  it("lists short roles and lands with their count, and the gaps Deck stats doesn't count", () => {
    const stats = [line("ramp", "roles", 5, 10), line("removal", "roles", 9, 9), line("lands", "mana", 36, 36)];
    expect(exampleShortLines(["curve", "sources:B"], stats, null)).toEqual([
      { label: "ramp", short: 5 },
      { label: "Mana curve", short: null },
      { label: "Black sources", short: null },
    ]);
  });

  it("is empty for a build short of nothing", () => {
    expect(exampleShortLines([], [line("ramp", "roles", 10, 10)], null)).toEqual([]);
  });
});

describe("previewCards", () => {
  it("takes from each group in turn until it has enough", () => {
    expect(previewCards([["a", "b", "c"], ["d"], ["e", "f"]], 5)).toEqual(["a", "d", "e", "b", "f"]);
  });

  it("gives all there is when that is fewer", () => {
    expect(previewCards([["a"], []], 5)).toEqual(["a"]);
  });
});

describe("the example in the repo", () => {
  const example = snapshot as unknown as DiscoverExample;
  const { build } = example;

  it("is a whole deck: its cards and basics fill every slot", () => {
    const cards = build.groups.reduce((n, group) => n + group.cards.length, 0) + build.basics.reduce((n, basic) => n + basic.quantity, 0);
    expect(cards).toBe(build.filled);
    expect(build.filled).toBe(build.slots);
  });

  it("lists the commanders after the best match, each with cards to show", () => {
    expect(example.others).toHaveLength(EXAMPLE_MATCHES_SHOWN - 1);
    for (const match of example.others) {
      expect(match.commanders.map((c) => c.id)).not.toEqual(example.commanders.map((c) => c.id));
      expect(match.signature.length).toBeGreaterThan(0);
      expect(match.popularMissing.length).toBeGreaterThan(0);
    }
  });
});
