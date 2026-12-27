"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, CircleMinus, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { COMMANDER_DECK_SIZE } from "@mtg/core/commander";
import { STAT_TOLERANCE_MIN_CARDS, STAT_TOLERANCE_SHARE } from "@mtg/core/journey";
import type { BuildMode, BuildScorer, LEARNED_ADD_FEATURES_V5 } from "@mtg/core/scoring";
import type { AdminBuildExplainer, AdminLearnedRanker } from "@/lib/admin/types";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { adminApi } from "./api";
import { Board } from "./console/board";
import { ConsolePage } from "./console/page";
import { Sheet } from "@/components/ui/sheet";
import { FOCUS_RING, LABEL_TITLE, SECTION_TITLE } from "@/lib/constants";

const SECTION = "flex min-w-0 flex-col gap-2 border-t border-seam pt-4 first:border-t-0 first:pt-0";
const STEP = "text-sm font-semibold text-muted-foreground";
const PROSE = "max-w-prose text-sm";
const FORMULA = "overflow-x-auto border-l-2 border-brass bg-sleeve px-3 py-2 font-mono text-sm whitespace-pre";
const LIST = "flex max-w-prose list-decimal flex-col gap-1 pl-5 text-sm";
/** Placeholder blocks while the settings load. */
const SKELETON_SECTIONS = 5;
/** The example deck in the slot picture: two colours, the most common identity size. */
const EXAMPLE_COLOURS = 2;
/** Colour counts a commander can have, colourless to five: the build lists' indexes. */
const COLOUR_COUNT_LABELS = ["Colorless", "1", "2", "3", "4", "5"];
const PERCENT = 100;
/** The calculator's opening example: a card three of a commander's five decks run, at an 8% colour rate. */
const EXAMPLE_DECKS_WITH = 3;
const EXAMPLE_DECKS = 5;
const EXAMPLE_PRIOR_PERCENT = 8;
/** Above this share the prior outweighs the decks in the calculator's verdict. */
const PRIOR_MAJORITY = 0.5;

/** Build's modes in the order the page lists them; the page follows a build from a collection, so its scorer leads. */
const MODES: readonly (readonly [BuildMode, string])[] = [
  ["collection", "From a collection"],
  ["allCards", "From all cards"],
];

/**
 * The learned features in plain words, every input of a v5 row among them. A feature this list doesn't name (a later
 * row's) shows its own name (`labelOf`).
 */
const FEATURE_LABELS = {
  "commander rate (logit)": "Commander play rate",
  "colour baseline (logit)": "Color baseline",
  "commander rate × decks": "Commander rate × decks",
  "baseline × decks": "Baseline × decks",
  "play rate unknown": "Play rate unknown",
  "pair affinity": "Pair affinity",
  "staple score": "Staple score",
  "mana value": "Mana value",
  // Card types are measured against creatures, which have no column.
  instant: "Instant",
  sorcery: "Sorcery",
  artifact: "Artifact",
  enchantment: "Enchantment",
  planeswalker: "Planeswalker",
  battle: "Battle",
  "bracket tilt": "Bracket tilt",
  "game changer": "Game Changer",
  "game changer × bracket": "Game Changer × bracket",
  "commander bracket lift": "Commander bracket lift",
  "card age (log months)": "Card age",
  "new card": "New card",
  "efficiency, best job": "Mana saved, best job",
  "efficiency, mean over jobs": "Mana saved, average job",
  "job share at its mana value": "Share of its job's play",
  "separate jobs (log)": "Jobs done at once",
  "no job": "No job",
  "price (log)": "Price",
  "no price": "No price",
  "commander tag profile": "Fits the commander's decks",
  "commander tags cosine": "Fits the commander's own tags",
  untagged: "No tags",
  "commander tribe": "Shares the commander's creature type",
  "names commander tribe": "Names the commander's creature type",
  "commander keywords": "Keywords the commander names",
  "similar commanders rate (logit)": "Similar commanders' play rate",
  "similar commanders tags": "Fits similar commanders' decks",
} satisfies Record<(typeof LEARNED_ADD_FEATURES_V5)[number], string>;
const labelOf = (feature: string) => (FEATURE_LABELS as Record<string, string>)[feature] ?? feature;
/**
 * Inputs that come from other players' decks: play rates, their bracket splits, card pairs, and what the commander's and
 * similar commanders' decks favour. Mana saved isn't one: it is the card's own mana value, only measured against the
 * play-weighted middle of its job.
 */
const CROWD_FEATURES = new Set<string>([
  "commander rate (logit)",
  "colour baseline (logit)",
  "commander rate × decks",
  "baseline × decks",
  "pair affinity",
  "bracket tilt",
  "commander bracket lift",
  "job share at its mana value",
  "commander tag profile",
  "similar commanders rate (logit)",
  "similar commanders tags",
]);

const pct = (share: number) => `${Math.round(share * PERCENT)}%`;
const weightOf = (ranker: AdminLearnedRanker | null, feature: string) => {
  const i = ranker?.features.indexOf(feature) ?? -1;
  return i >= 0 ? (ranker?.weights[i] ?? null) : null;
};
/** How much of a ranker's weight sits on inputs from other players' decks; null when it has no weight at all. */
const crowdShareOf = ({ features, weights }: AdminLearnedRanker) => {
  const pull = (counts: (feature: string) => boolean) =>
    features.reduce((sum, f, i) => sum + (counts(f) ? Math.abs(weights[i] ?? 0) : 0), 0);
  const total = pull(() => true);
  return total > 0 ? pull((f) => CROWD_FEATURES.has(f)) / total : null;
};
/** The fitted row a scorer reads; null for the blend. */
const rankerOf = (d: AdminBuildExplainer, scorer: BuildScorer) => (scorer === "blend" ? null : d.rankers[scorer]);
const scorerName = (d: AdminBuildExplainer, scorer: BuildScorer) => {
  if (scorer === "blend") return "Hand-set blend";
  return `${scorer === "grade" ? "Card grade" : "Learned ranker"} v${d.rankers[scorer]?.version ?? "?"}`;
};
/** The hand-set blend's weights as a sum, largest first; those at 0 are left out. */
const blendFormula = (d: AdminBuildExplainer) =>
  Object.entries(d.addWeights)
    .filter(([, w]) => w > 0)
    .sort(([, a], [, b]) => b - a)
    .map(([component, w]) => `${w} · ${component}`)
    .join("  +  ");
const Num = ({ children }: { children: ReactNode }) => <span className="font-mono whitespace-nowrap">{children}</span>;

/**
 * How Build makes a deck from a commander and a collection, step by step, with the numbers production runs on read live:
 * what scores each mode's spells and its weights, the build's counts and floors, the corpus thresholds and the role
 * targets. Written for the owner, from `@mtg/core/scoring` `buildDeck` and the `serving_build_pool` read; when the code changes, this text
 * changes with it. The numbers can't drift: they're the stored settings.
 */
export function BuildExplainerView() {
  const query = useQuery({ queryKey: ["admin", "build-explainer"], queryFn: () => adminApi.getBuildExplainer() });
  const d = query.data;

  return (
    <ConsolePage title="How Build works">
      <div className="grid min-w-0 items-start gap-3 sm:gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <Board flush label="Steps" className="max-lg:hidden lg:sticky lg:top-4">
          <ol>
            {CONTENTS.map(([id, label]) => (
              <li key={id} className="border-b border-seam last:border-b-0">
                <a
                  href={`#${id}`}
                  className={cn(
                    FOCUS_RING,
                    "flex min-h-10 items-center px-4 text-sm text-primary hover:bg-accent/60 focus-visible:-outline-offset-2",
                  )}
                >
                  {label}
                </a>
              </li>
            ))}
          </ol>
        </Board>
        <Sheet as="div" padding="wide" inset className="paper flex min-w-0 flex-col gap-4">
          <p className={cn(PROSE, "text-muted-foreground")}>The numbers are the settings Build runs on now.</p>
          {query.isError && <ErrorText>{query.error.message}</ErrorText>}
          {!d && !query.isError && (
            <div className="flex flex-col gap-4" role="status" aria-label="Loading the settings">
              {Array.from({ length: SKELETON_SECTIONS }, (_, i) => (
                <Skeleton key={i} className="h-24 w-full" />
              ))}
            </div>
          )}
          {d && <Explainer d={d} />}
        </Sheet>
      </div>
    </ConsolePage>
  );
}

/** The sheet's sections by their headings' ids, for the list beside it. */
const CONTENTS: readonly (readonly [string, string])[] = [
  ["bx-overview", "In short"],
  ["bx-inputs", "1. What goes in"],
  ["bx-pool", "2. The pool"],
  ["bx-score", "3. The score"],
  ["bx-targets", "4. The skeleton"],
  ["bx-power", "5. Power first"],
  ["bx-roles", "6. Role quotas"],
  ["bx-bands", "7. Card types and curve"],
  ["bx-fill", "8. The remaining spells"],
  ["bx-lands", "9. Nonbasic lands"],
  ["bx-basics", "10. Basics"],
  ["bx-result", "11. What comes back"],
  ["bx-pitfalls", "Pitfalls"],
];

function Explainer({ d }: { d: AdminBuildExplainer }) {
  const { minDecks, fullDecks, shrinkAlpha, edhrecPriorCap } = d.corpus;
  // The scorers in service, the collection's first, each once.
  const scorers = [...new Set(MODES.map(([mode]) => d.modes[mode].scorer))];
  const rankers = scorers.flatMap((scorer) => {
    const ranker = rankerOf(d, scorer);
    return ranker ? [{ scorer, name: scorerName(d, scorer), ranker, crowdShare: crowdShareOf(ranker) }] : [];
  });
  const own = rankers.find((r) => r.scorer === d.modes.collection.scorer) ?? null;
  const newCard = weightOf(own?.ranker ?? null, "new card");
  const newCardMonths = own?.ranker.newCardMonths ?? null;
  const groupPriorDecks = own ? own.ranker.groupPriorDecks : d.blendGroupPriorDecks;
  const switchWords =
    fullDecks <= minDecks
      ? `at ${minDecks} decks every target switches to the commander's own in one step, with no blend between`
      : `targets slide from generic to the commander's own between ${minDecks} and ${fullDecks} decks`;
  const floor = d.build.qualityFloor;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section aria-labelledby="bx-overview" className={SECTION}>
        <h2 id="bx-overview" className={SECTION_TITLE}>
          One card at a time, never going back
        </h2>
        <div className="grid min-w-0 gap-4 md:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2">
            <p className={PROSE}>
              Build fills the deck in order: kept cards; Sol Ring, Command Tower and Arcane Signet whenever they are available; at bracket 3
              and up the win condition, Game Changers and Combos; then role quotas, card types, the curve, the remaining spells and the mana
              base. Each pick is the best card the collection still has. The collection decides what can go in; the score decides the order.
            </p>
            <Scorers d={d} />
            {rankers.map(
              ({ scorer, name, crowdShare }) =>
                crowdShare !== null && (
                  <p key={scorer} className={PROSE}>
                    <Num>{pct(crowdShare)}</Num> of <b>{name}</b>&apos;s weight sits on inputs taken from other players&apos; decks: play
                    rates, their bracket splits{" "}
                    {scorer === "grade" ? "and card pairs, and what this and similar commanders' decks favor" : "and card pairs"}.
                  </p>
                ),
            )}
          </div>
          <SlotPlan d={d} />
        </div>
      </section>

      <section aria-labelledby="bx-inputs" className={SECTION}>
        <p className={STEP}>Step 1</p>
        <h2 id="bx-inputs" className={SECTION_TITLE}>
          What goes in
        </h2>
        <p className={PROSE}>
          The commander (or a partner pair), the bracket asked for and whether Game Changers are allowed, the collection, any cards to keep
          (they go in first and are never taken out), and optionally money: a budget, a per-card cap, or a fill by value.
        </p>
        <div className={FORMULA}>
          {
            "available = owned copies + owned copies of rules-identical twins\n          − copies held by the player's other decks marked built\nbasic lands are always available"
          }
        </div>
        <p className={PROSE}>
          A twin stands in for a card the player doesn&apos;t own. A card whose every copy is in another built deck is a conflict, and Build
          skips it.
        </p>
      </section>

      <section aria-labelledby="bx-pool" className={SECTION}>
        <p className={STEP}>Step 2</p>
        <h2 id="bx-pool" className={SECTION_TITLE}>
          The pool: at most <Num>{d.poolCards * 2}</Num> owned cards
        </h2>
        <ol className={LIST}>
          <li>
            <b>The commander&apos;s list</b>: owned cards ranked by this commander&apos;s play, top <Num>{d.poolCards}</Num>.
          </li>
          <li>
            <b>The colors&apos; list</b>: owned cards ranked by how often decks of these colors play them, top <Num>{d.poolCards}</Num>.
          </li>
        </ol>
        <p className={PROSE}>
          Each list is cut before the two are joined, so a card on both takes a place in each. A commander has a list of its own once its
          decks, plus up to <Num>{edhrecPriorCap}</Num> from its EDHREC page, reach <Num>{minDecks}</Num>: that&apos;s{" "}
          <Num>{d.commanderLists.own.toLocaleString()}</Num> of <Num>{d.commanderLists.all.toLocaleString()}</Num> commanders and pairs. The
          others get the colors&apos; list alone. A card no deck plays is on neither list and can never be picked.
        </p>
      </section>

      <section aria-labelledby="bx-score" className={SECTION}>
        <p className={STEP}>Step 3</p>
        <h2 id="bx-score" className={SECTION_TITLE}>
          The score
        </h2>
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            {rankers.length > 0 && (
              <>
                <p className={PROSE}>The weights, means and spreads were fitted by hiding cards from real decks.</p>
                <div className={FORMULA}>{"score = σ(slope · Σ wᵢ · (xᵢ − meanᵢ) / spreadᵢ + intercept)"}</div>
                {scorers.includes("grade") && (
                  <p className={PROSE}>
                    A job is something a card is tagged as doing, such as ramp or removal. Mana saved is how far the card sits under the
                    usual mana value for its job. Price is its lowest-priced printing&apos;s, read as a sign of strength.
                  </p>
                )}
                <p className={PROSE}>
                  Only pair affinity changes as the deck grows. Role gaps and the curve aren&apos;t in the score (their fitted weights came
                  out negative), so steps 6 and 7 handle them as quotas and bands.
                  {newCard !== null && newCard !== 0 && newCardMonths !== null && (
                    <>
                      {" "}
                      A new card is at most <Num>{newCardMonths}</Num> months old.
                    </>
                  )}{" "}
                  When too few decks could have run a card, its play rates read as the candidates&apos; median.
                </p>
              </>
            )}
            {scorers.includes("blend") && (
              <>
                <p className={PROSE}>
                  {MODES.filter(([mode]) => d.modes[mode].scorer === "blend")
                    .map(([, label]) => label)
                    .join(" and ")}
                  : the hand-set blend. Its role, curve and pair parts move with every pick.
                </p>
                <div className={FORMULA}>{blendFormula(d)}</div>
              </>
            )}
          </div>
          {rankers.length > 0 && (
            <div className="flex min-w-0 flex-col gap-4">
              {rankers.map(({ scorer, name, ranker }) => (
                <WeightBars key={scorer} name={name} features={ranker.features} weights={ranker.weights} />
              ))}
            </div>
          )}
        </div>
        <ShrinkCalculator alpha={shrinkAlpha} groupPriorDecks={groupPriorDecks} edhrecCap={edhrecPriorCap} />
      </section>

      <section aria-labelledby="bx-targets" className={SECTION}>
        <p className={STEP}>Step 4</p>
        <h2 id="bx-targets" className={SECTION_TITLE}>
          The skeleton
        </h2>
        <p className={PROSE}>
          Generic targets until the commander has <Num>{minDecks}</Num> decks of ours (EDHREC&apos;s page doesn&apos;t count here); then{" "}
          {switchWords}.
        </p>
        <div className="grid min-w-0 gap-4 md:grid-cols-2">
          <div className="overflow-x-auto">
            <table className="w-full max-w-md text-left text-sm tabular-nums">
              <caption className="sr-only">Generic land, basic land and color source counts by color count</caption>
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 font-normal">Colors</th>
                  <th className="py-1 pl-3 text-right font-normal">Lands</th>
                  <th className="py-1 pl-3 text-right font-normal">Basics</th>
                  <th className="py-1 pl-3 text-right font-normal">Source cap</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-seam">
                {COLOUR_COUNT_LABELS.map((label, i) => (
                  <tr key={label}>
                    <td className="py-1.5">{label}</td>
                    <td className="py-1.5 pl-3 text-right font-mono">{d.build.landCounts[i]}</td>
                    <td className="py-1.5 pl-3 text-right font-mono">{d.build.basicLandCounts[i]}</td>
                    <td className="py-1.5 pl-3 text-right font-mono">{d.build.colourSourceCaps[i] ?? "none"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <table className="w-full max-w-xs text-left text-sm tabular-nums">
              <caption className="sr-only">Generic role targets</caption>
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 font-normal">Role</th>
                  <th className="py-1 pl-3 text-right font-normal">Target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-seam">
                {d.roleTargets.map((r) => (
                  <tr key={r.label}>
                    <td className="py-1.5">{r.label}</td>
                    <td className="py-1.5 pl-3 text-right font-mono">{r.target}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className={PROSE}>
              Card types and curve bars take Deck stats&apos; targets. A line is in band within <Num>{pct(STAT_TOLERANCE_SHARE)}</Num> of
              its target, and at least <Num>{STAT_TOLERANCE_MIN_CARDS}</Num> card either way.
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="bx-power" className={SECTION}>
        <p className={STEP}>Step 5</p>
        <h2 id="bx-power" className={SECTION_TITLE}>
          Power first, at bracket 3 and up
        </h2>
        <ol className={LIST}>
          <li>
            <b>Win condition</b>: the best supported win route, a finisher or a complete combo with a payoff, goes in as a unit: every
            missing piece or none. It reads the board the deck is headed for: the creature target, capped by the creatures the deck holds or
            can still take within the bracket and budget. When that board is too narrow for a combat or drain finish, the win route and the
            Combos wait until after the role quotas, as before. When nothing fits, the win route is tried once more after the role quotas.
          </li>
          <li>
            <b>Game Changers</b>: the bracket&apos;s allowance, best first above <Num>{floor}</Num>. The win route&apos;s own count toward
            it.
          </li>
          <li>
            <b>Combos</b>:{" "}
            {d.build.extraCombos > 0 ? (
              <>
                up to <Num>{d.build.extraCombos}</Num> more complete combos that fit the commander, each a unit through the same checks as
                the win route.
              </>
            ) : (
              <>
                off. <Num>scoring.build.extraCombos</Num> is unset or 0, so no combo goes in beyond the win route. Set above 0, it places up
                to that many complete combos that fit the commander, each a unit through the same checks as the win route.
              </>
            )}
          </li>
        </ol>
        <p className={PROSE}>
          In Combos a combo goes in only when this commander&apos;s decks play it: every two of its pieces other than the commander are a
          pair in the commander&apos;s own pair table, and when the commander is a piece, every other piece has commander synergy above 0.{" "}
          {d.build.reachBracket
            ? "As the win route, being played only ranks a combo ahead of the others."
            : "The same goes for the win route."}{" "}
          Combat and drain finishes don&apos;t need it.
        </p>
        <p className={PROSE}>
          <b>Reaching the bracket</b>:{" "}
          {d.build.reachBracket ? (
            <>
              when the finished spells still read under the bracket asked, at 3 and 4, Build makes the smallest change that lands on it: a
              complete combo that needs nothing beyond its pieces or enough Game Changers, whichever keeps Deck stats closest to where they
              were and then gives up least score; else extra turns; else stronger cards for weaker ones. It never spends past the budget,
              takes out a kept card or goes over the bracket.
            </>
          ) : (
            <>
              off. <Num>scoring.build.reachBracket</Num> is unset or false, so a build that lands under the bracket asked stays there.
            </>
          )}
        </p>
        <p className={PROSE}>
          The win route, Game Changers and Combos go in before the role quotas, so the fills after them can&apos;t crowd them out, and they
          count toward every line after them. Brackets 1 and 2 skip this step.
        </p>
      </section>

      <section aria-labelledby="bx-roles" className={SECTION}>
        <p className={STEP}>Step 6</p>
        <h2 id="bx-roles" className={SECTION_TITLE}>
          Role quotas
        </h2>
        <ol className={LIST}>
          <li>Find the role furthest below its target, as a share of the target.</li>
          <li>Take the best-scoring owned card that fills it. Card-type and curve bands may break: a role matters more.</li>
          <li>Repeat until every role is full, or nothing owned can fill the one still short.</li>
        </ol>
        <p className={PROSE}>
          A card in two roles counts for both. The quota takes the best <i>ramp card owned</i>, not the best card owned, and roles come from
          the cards&apos; tags, so a card the tags miss never counts for its role. At bracket 3 and up, when no win route fit in step 5,
          it&apos;s tried once more here, on the board the roles made.
        </p>
      </section>

      <section aria-labelledby="bx-bands" className={SECTION}>
        <p className={STEP}>Step 7</p>
        <h2 id="bx-bands" className={SECTION_TITLE}>
          Card types and curve, up to the bottom of their bands
        </h2>
        <p className={PROSE}>
          Each card type, then each curve bar, is topped up to the low edge of its band, best score first, taking only cards that don&apos;t
          push another line over the top of its band.
        </p>
        <div className={FORMULA}>{`aim = ceil(target − max(${STAT_TOLERANCE_SHARE} · target, ${STAT_TOLERANCE_MIN_CARDS}))`}</div>
      </section>

      <section aria-labelledby="bx-fill" className={SECTION}>
        <p className={STEP}>Step 8</p>
        <h2 id="bx-fill" className={SECTION_TITLE}>
          The remaining spells
        </h2>
        <ol className={LIST}>
          <li>Fewest bands broken first: a card inside every band beats any card that breaks one, whatever the scores.</li>
          <li>Then the highest score, recomputed after every pick.</li>
          <li>Ties: the staple score, then the name, then the id.</li>
        </ol>
        <p className={PROSE}>
          Bracket rules are hard limits: Game Changers past the bracket&apos;s allowance, extra turns past its limit and combos it forbids
          are skipped. Spells have no quality floor: a weak owned card beats an empty slot. With money opened, a value fill ranks unowned
          cards by <Num>{`(score − ${floor}) / max(price, $${d.priceFloorUsd})`}</Num>.
        </p>
      </section>

      <section aria-labelledby="bx-lands" className={SECTION}>
        <p className={STEP}>Step 9</p>
        <h2 id="bx-lands" className={SECTION_TITLE}>
          Nonbasic lands, color sources first
        </h2>
        <ol className={LIST}>
          <li>Each color&apos;s source target is the Karsten number of its hardest card, capped for the color count.</li>
          <li>While a color is short, take the best owned land that makes it; otherwise the best land.</li>
          <li>
            A land that always enters tapped has to make more of the short colors than the best land that can enter untapped, and stops at
            as many as the commander&apos;s decks run on average. Otherwise it goes in only while no land that can enter untapped makes a
            short color.
          </li>
          <li>
            Stop when the best land left scores under <Num>{floor}</Num>, unless basics alone would leave a color short or sit over their
            band.
          </li>
        </ol>
        <p className={PROSE}>Lands never use the learned ranker. They&apos;re scored on the hand-set blend:</p>
        <div className={FORMULA}>{blendFormula(d)}</div>
      </section>

      <section aria-labelledby="bx-basics" className={SECTION}>
        <p className={STEP}>Step 10</p>
        <h2 id="bx-basics" className={SECTION_TITLE}>
          Basics fill the land count
        </h2>
        <p className={PROSE}>
          Each basic goes to the color furthest below its source target. Once every color meets it, the rest split by the colored mana
          symbols in the spells and commander (hybrid counts half to each color; a color no spell asks for gets none).
        </p>
      </section>

      <section aria-labelledby="bx-result" className={SECTION}>
        <p className={STEP}>Step 11</p>
        <h2 id="bx-result" className={SECTION_TITLE}>
          What comes back
        </h2>
        <ul className="flex max-w-prose list-disc flex-col gap-1 pl-5 text-sm">
          <li>The deck grouped by card type, each card with its score and origin (kept, picked or bought to fill).</li>
          <li>The Deck stats lines the collection left short, and the slots still open.</li>
          <li>
            <b>Combos one card short</b>: a report, not a step. Combos the finished deck is one card away from, within the bracket and
            budget, for the player to add. Build places none of them.
          </li>
          <li>The finished deck&apos;s estimated bracket.</li>
        </ul>
        <p className={PROSE}>Kept cards are scored last against the rest, for display only: Build never removes one.</p>
      </section>

      <section aria-labelledby="bx-pitfalls" className={SECTION}>
        <h2 id="bx-pitfalls" className={SECTION_TITLE}>
          Pitfalls, worst first
        </h2>
        <ul className="flex max-w-prose flex-col divide-y divide-seam">
          <Pitfall level="high" title="It builds the crowd's deck from the player's cards">
            A card great for the player&apos;s plan but rarely played can still lose to the staple everyone runs.
          </Pitfall>
          <Pitfall level="high" title="Cards nobody plays are invisible">
            Only owned cards on the commander&apos;s or the colors&apos; top-{d.poolCards} list are scored. A card no deck runs is on
            neither.
          </Pitfall>
          <Pitfall level="high" title={`A switch at ${minDecks} decks`}>
            Below {minDecks} decks of ours the land counts and role targets are generic, and without an EDHREC page the pool is the
            colors&apos; list too, so the deck is &quot;good cards in these colors&quot;. Then {switchWords}.
          </Pitfall>
          {newCard !== null && newCard < 0 && (
            <Pitfall level="medium" title="New cards start behind">
              A card at most {newCardMonths} months old takes a {newCard.toFixed(2)} weight.
            </Pitfall>
          )}
          <Pitfall level="medium" title="Greedy, with no going back">
            An early pick is never traded for two cards that work better together; pair affinity counts only cards already in the deck. Only
            the win route and Combos go in as units.
          </Pitfall>
          <Pitfall level="medium" title="Quotas outrank quality">
            Role quotas look only at cards in the role, and in the fill, staying inside every band beats a higher score.
          </Pitfall>
          <Pitfall level="medium" title="No floor for spells">
            A thin collection gives a full deck with filler where the gaps are. Only roles, types, curve and lands are reported short.
          </Pitfall>
          <Pitfall level="medium" title="Roles depend on tags">
            A card the tags miss doesn&apos;t count for its role, so the deck can run more ramp or removal than it needs.
          </Pitfall>
          <Pitfall level="low" title="Copies in other built decks don't count">
            A card whose every copy is in a deck marked built is skipped, even when the player would move it.
          </Pitfall>
          <Pitfall level="low" title="Lands are scored on the old blend">
            Nonbasic lands use the hand-set blend with a {floor} floor, so an owned land can lose its slot to a basic unless a color is
            short.
          </Pitfall>
          <Pitfall level="low" title="The same collection gives the same deck">
            No randomness and no second version: ties break on the staple score, the name, then the id.
          </Pitfall>
          {groupPriorDecks === null ? (
            <Pitfall level="low" title="EDHREC shapes the rates">
              Where EDHREC lists a card for the commander, its rate is the prior with up to {edhrecPriorCap} decks of weight, so for thinly
              played commanders the rates lean on EDHREC more than on our decks.
            </Pitfall>
          ) : (
            <Pitfall level="low" title="EDHREC shapes the pool">
              Where EDHREC lists a card for the commander, its rate orders the commander&apos;s list with up to {edhrecPriorCap} decks of
              weight, so for thinly played commanders it can decide which cards are scored. The score itself leans on EDHREC only where our
              bracket counts are missing.
            </Pitfall>
          )}
        </ul>
      </section>
    </div>
  );
}

/** The 99 slots of an example two-colour build on the generic targets, coloured by the step that fills them. */
function SlotPlan({ d }: { d: AdminBuildExplainer }) {
  const slots = COMMANDER_DECK_SIZE - 1;
  const lands = d.build.landCounts[EXAMPLE_COLOURS] ?? 0;
  const basics = Math.min(lands, d.build.basicLandCounts[EXAMPLE_COLOURS] ?? 0);
  const spells = slots - lands;
  const roles = Math.min(spells, Math.round(d.roleTargets.reduce((s, r) => s + r.target, 0)));
  const parts = [
    { label: "Role quotas", count: roles, className: "bg-brass" },
    { label: "Types, curve and remaining spells", count: spells - roles, className: "bg-brass-light" },
    { label: "Nonbasic lands", count: lands - basics, className: "bg-cat-land" },
    { label: "Basics", count: basics, className: "bg-muted" },
  ];
  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <div className="grid grid-cols-11 gap-1" role="img" aria-label={parts.map((p) => `${p.label} ${p.count}`).join(", ")}>
        {parts.flatMap((p) =>
          Array.from({ length: p.count }, (_, i) => (
            <span key={`${p.label}-${i}`} className={cn("aspect-[5/7] rounded-sm border border-seam", p.className)} />
          )),
        )}
      </div>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        {parts.map((p) => (
          <li key={p.label} className="flex items-center gap-2">
            <span aria-hidden className={cn("size-3 shrink-0 rounded-sm border border-seam", p.className)} />
            {p.label} <Num>{p.count}</Num>
          </li>
        ))}
      </ul>
      <figcaption className="text-xs text-muted-foreground">
        A two-color commander on the generic targets, before cards that fill two roles. At bracket 3 and up the win condition and Game
        Changers go in first and count toward the roles they fill.
      </figcaption>
    </figure>
  );
}

/** What ranks each mode's spells now, and what would if the card grade couldn't be read. */
function Scorers({ d }: { d: AdminBuildExplainer }) {
  const graded = MODES.some(([mode]) => d.modes[mode].scorer === "grade");
  const off = MODES.filter(([mode]) => !d.modes[mode].gradeSwitchedOn);
  const unusable = MODES.some(([mode]) => d.modes[mode].gradeSwitchedOn && d.modes[mode].scorer !== "grade");
  return (
    <>
      <table className="w-full max-w-prose text-left text-sm">
        <caption className="sr-only">What ranks the spells, by where the cards come from</caption>
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="py-1 font-normal">Build</th>
            <th className="py-1 pl-3 font-normal">Spells ranked by</th>
            {graded && <th className="py-1 pl-3 font-normal">If the grade can&apos;t be read</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-seam">
          {MODES.map(([mode, label]) => {
            const { scorer, fallback } = d.modes[mode];
            return (
              <tr key={mode}>
                <td className="py-1.5">{label}</td>
                <td className="py-1.5 pl-3 font-semibold">{scorerName(d, scorer)}</td>
                {graded && <td className="py-1.5 pl-3">{scorer === "grade" ? scorerName(d, fallback) : "—"}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {off.length > 0 && (
        <p className={PROSE}>
          The card grade is switched off
          {off.length < MODES.length && ` for builds ${off.map(([, label]) => label.toLowerCase()).join(" and ")}`} (
          <Num>scoring.build.grade</Num>).
        </p>
      )}
      {unusable && (
        <p className={PROSE}>
          The card grade is switched on but can&apos;t be used. The <Num>recs.grade</Num> error ticket says why.
        </p>
      )}
    </>
  );
}

/** Below this a weight reads "0.00" at two places. */
const ROUNDS_TO_ZERO = 0.005;
/** "0.02", and "0.00" on either side of zero: a small negative would read "-0.00". */
const twoPlaces = (w: number) => (Math.abs(w) < ROUNDS_TO_ZERO ? "0.00" : w.toFixed(2));

/** Each learned weight per standard deviation, largest first; a negative weight pushes a card down. */
function WeightBars({ name, features, weights }: { name: string; features: readonly string[]; weights: readonly number[] }) {
  const rows = features.map((f, i) => ({ label: labelOf(f), w: weights[i] ?? 0 })).sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
  const max = Math.max(...rows.map((r) => Math.abs(r.w)), Number.EPSILON);
  return (
    <figure className="flex min-w-0 flex-col gap-1">
      <h3 className={LABEL_TITLE}>{name}</h3>
      {/* The card grade has over thirty: two columns, read down, where there is room. */}
      <ul aria-label={`${name}: weights per standard deviation`} className="gap-x-10 text-sm tabular-nums md:columns-2">
        {rows.map((r) => (
          <li
            key={r.label}
            className="grid break-inside-avoid grid-cols-[1fr_1fr_3rem] items-center gap-2 py-0.5 md:grid-cols-[3fr_2fr_3rem]"
          >
            <span>{r.label}</span>
            <span
              aria-hidden
              className={cn("block h-3", r.w < 0 ? "bg-muted-foreground" : "bg-foreground")}
              style={{ width: `${(Math.abs(r.w) / max) * PERCENT}%` }}
            />
            <span className="text-right font-mono">{twoPlaces(r.w)}</span>
          </li>
        ))}
      </ul>
      <figcaption className="text-xs text-muted-foreground">
        Weights per standard deviation, so sizes compare. Gray bars are negative: they push a card down.
      </figcaption>
    </figure>
  );
}

/**
 * The commander play rate as the score reads it: decks shrunk toward a prior, to try with any numbers. With
 * `groupPriorDecks` the decks are the asked bracket's group's (`bandMatchedRates`), where EDHREC has no part.
 */
function ShrinkCalculator({ alpha, groupPriorDecks, edhrecCap }: { alpha: number; groupPriorDecks: number | null; edhrecCap: number }) {
  const storedAlpha = groupPriorDecks ?? alpha;
  const grouped = groupPriorDecks !== null;
  const [decksWith, setDecksWith] = useState(String(EXAMPLE_DECKS_WITH));
  const [decks, setDecks] = useState(String(EXAMPLE_DECKS));
  const [prior, setPrior] = useState(String(EXAMPLE_PRIOR_PERCENT));
  const [priorDecks, setPriorDecks] = useState(String(storedAlpha));
  const read = (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  const n = read(decks);
  const x = Math.min(read(decksWith), n);
  const p = Math.min(read(prior), PERCENT) / PERCENT;
  const a = Math.max(read(priorDecks), Number.EPSILON);
  const shrunk = (x + a * p) / (n + a);
  const pull = a / (n + a);
  const fields: [string, string, string, (v: string) => void][] = [
    ["bx-dw", "Commander's decks running the card", decksWith, setDecksWith],
    ["bx-dn", grouped ? "Commander's decks in the bracket group" : "Commander's decks since its release", decks, setDecks],
    ["bx-prior", "Colors' rate (the prior), %", prior, setPrior],
    ["bx-alpha", "Prior weight α, decks", priorDecks, setPriorDecks],
  ];
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-seam p-3">
      <h3 className={LABEL_TITLE}>Play rate, shrunk</h3>
      <p className={PROSE}>
        {grouped ? (
          <>
            Rates are read from decks in the group of the bracket asked for: 1–2, 3, 4–5 or tournament. A handful of decks is noise, so the
            commander&apos;s rate is pulled toward the colors&apos; rate in that group with <Num>{storedAlpha}</Num> decks of weight.
          </>
        ) : (
          <>
            A rate from a handful of decks is noise, so it&apos;s pulled toward the colors&apos; rate with <Num>{storedAlpha}</Num> decks of
            weight, or toward EDHREC&apos;s rate with up to <Num>{edhrecCap}</Num> when EDHREC lists the card for this commander.
          </>
        )}
      </p>
      <div className={FORMULA}>{"rate = (decks running it + α · prior) / (commander's decks + α)"}</div>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {fields.map(([id, label, value, set]) => (
          <label key={id} htmlFor={id} className="flex min-w-0 flex-col gap-1 text-sm">
            {label}
            <Input
              id={id}
              type="number"
              inputMode="decimal"
              min={0}
              value={value}
              onChange={(e) => set(e.target.value)}
              className="font-mono"
            />
          </label>
        ))}
      </div>
      <dl className="grid grid-cols-3 gap-3 text-sm">
        <div>
          <dt className="text-muted-foreground">Raw</dt>
          <dd className="font-mono text-2xl">{n > 0 ? pct(x / n) : "—"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Shrunk</dt>
          <dd className="font-mono text-2xl">{pct(shrunk)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">On the prior</dt>
          <dd className="font-mono text-2xl">{pct(pull)}</dd>
        </div>
      </dl>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {n === 0
          ? "No decks yet: the prior is the whole rate."
          : pull > PRIOR_MAJORITY
            ? `${n} decks can't say much: the prior carries ${pct(pull)} of the weight.`
            : `${n} decks speak for themselves: the prior carries ${pct(pull)} of the weight.`}
      </p>
    </div>
  );
}

const PITFALL_LEVELS = {
  high: { label: "High", Icon: CircleAlert, className: "text-destructive" },
  medium: { label: "Medium", Icon: TriangleAlert, className: "text-warning" },
  low: { label: "Low", Icon: CircleMinus, className: "text-muted-foreground" },
} as const;

function Pitfall({ level, title, children }: { level: keyof typeof PITFALL_LEVELS; title: string; children: ReactNode }) {
  const { label, Icon, className } = PITFALL_LEVELS[level];
  return (
    <li className="flex flex-col gap-0.5 py-2 first:pt-0">
      <span className={cn("flex items-center gap-1 text-sm font-semibold", className)}>
        <Icon aria-hidden className="size-4 shrink-0" />
        {label}
        <span className="text-foreground">· {title}</span>
      </span>
      <span className="text-sm text-muted-foreground">{children}</span>
    </li>
  );
}
