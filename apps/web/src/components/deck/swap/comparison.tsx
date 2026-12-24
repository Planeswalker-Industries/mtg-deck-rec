"use client";

import { useId, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { CardId, CardRules, CardSummary, CorpusEvidence, CutReason, SwapSuggestion, TagRef } from "@mtg/core/contract";
import {
  compareSentences,
  isSweeper,
  popularityText,
  sentenceText,
  sharedCoverage,
  sharedJobWords,
  shownSentences,
  type SentenceCard,
  type StatLine,
  type SweeperOf,
  type TagsOf,
} from "@mtg/core/journey";
import { cn } from "cn";
import { displayName } from "@/lib/cards";
import { FOCUS_RING, PHONE_HIT_AREA, REGION_TITLE } from "@/lib/constants";
import { cutReasonShortLabel } from "@/lib/labels";
import { sweeperFrom } from "@/lib/sweepers";

/**
 * The disclosure's 44 px phone target (every Button has one), moved up 4 px: centred, its last pixels would lie over the
 * two answers that follow closely on a short phone or at large text.
 */
const HIT_AREA_CLEAR_OF_BUTTONS = cn(PHONE_HIT_AREA, "max-sm:after:top-[calc(50%-0.25rem)]");
/** The box around what changes: a thin brass line, as frames on paper are. */
const BOX_EDGE = "border-brass/50";
/** The strip behind "Why it's suggested": the hollow the cards' labels sit on (`well`), fading out to the right. */
const STRIP = "relative isolate before:absolute before:inset-0 before:-z-10 before:rounded-md before:well before:mask-r-from-40%";
/** The box's own heading names the sentences; only what follows them has one of its own. */
const WHY_GROUP = "Why it's suggested";
const LINES = "flex flex-col sm:gap-0.5 lg:gap-0";
const LINE = "relative pl-4 before:absolute before:left-1 before:content-['•']";
/** The heading for two cards that share no job the app can name. */
const NO_SHARED_JOB = "Compare cards";

/** What Swap knows about the deck beyond the two cards: whose decks play data names, and the jobs it counts. */
export interface SwapFacts {
  /** The commander's short name ("Gwen Stacy"); null when there is none to name. */
  commanderName: string | null;
  /** Deck stats' role lines, in their order; empty for a deck with no targets. */
  roles: readonly Pick<StatLine, "key" | "label">[];
  /** The deck's own cards' roles (`DeckAnalysis.cardRoles`): a card without `roles` of its own is read from these. */
  cardRoles: Readonly<Record<CardId, readonly string[]>>;
}

/**
 * The most specific job both cards do: mass removal (by its kind, when both are of one) or targeted removal by their
 * tags, else a role both fill. Null while the tags, or two sweepers' texts, are on their way, so nothing is claimed and
 * then taken back; with tags that couldn't be loaded, the roles alone answer.
 */
export function sharedJob(
  target: CardSummary,
  incoming: CardSummary,
  tagsOf: TagsOf,
  tagsFailed: boolean,
  { roles, cardRoles }: SwapFacts,
  sweeperOf: SweeperOf,
): string | null {
  if (!tagsFailed && (tagsOf(target.id) === undefined || tagsOf(incoming.id) === undefined)) return null;
  const sweepers = [target.id, incoming.id];
  if (sweepers.every((id) => isSweeper(tagsOf(id))) && sweepers.some((id) => sweeperOf(id) === undefined)) return null;
  const coverage = sharedCoverage(target.id, incoming.id, tagsOf, sweeperOf);
  if (coverage) return coverage.label;
  const rolesOf = (card: CardSummary) => card.roles ?? cardRoles[card.id] ?? [];
  const [out, into] = [rolesOf(target), rolesOf(incoming)];
  return roles.find((role) => out.includes(role.key) && into.includes(role.key))?.label ?? NO_SHARED_JOB;
}

/** A card as the sentences read it; what hasn't loaded is null, which they never take as "doesn't have it". */
function sentenceCard(card: CardSummary, rules: CardRules | null | undefined, tags: readonly TagRef[] | null | undefined): SentenceCard {
  const read = {
    name: card.name,
    typeLine: card.typeLine,
    manaValue: card.manaValue,
    keywords: card.keywords,
    power: rules?.power ?? null,
    toughness: rules?.toughness ?? null,
    tags: tags === undefined ? null : (tags ?? []),
  };
  // Every face's text, reminder text left in: the sentences strip it themselves.
  return { ...read, text: sentenceText(read, rules) };
}

/** No reasons and no tag matches: a correction's pair has its reason in the heading. */
const NO_REASONS: readonly CutReason[] = [];
const NO_MATCHES: SwapSuggestion["matchedTags"] = [];

/**
 * "What changes", the box under the two compared cards: true sentences on how they differ, then why this card is suggested
 * (the jobs both do, why the deck's card is up for a swap). Up to three sentences show. Below `lg` the box's heading opens
 * the rest and why it's suggested; from `lg` that reason shows and the rest is left out, so both answers stay on screen. Only what the suggestion carries is shown: no
 * scores and no weights.
 */
export function Comparison({
  outgoing,
  incoming,
  reasons = NO_REASONS,
  matchedTags = NO_MATCHES,
  popularity,
  targetRules,
  incomingRules,
  tagsOf,
  tagsFailed,
  facts,
}: {
  /** The card in the deck. */
  outgoing: CardSummary;
  /** The suggested card. */
  incoming: CardSummary;
  /** Why the deck's card is up for a swap (Swap). */
  reasons?: readonly CutReason[];
  /** The tags the suggestion matched on (Swap). */
  matchedTags?: SwapSuggestion["matchedTags"];
  /** Each card's play data; null where the step has none. */
  popularity: { outgoing: CorpusEvidence | null; incoming: CorpusEvidence | null } | null;
  /** `useCardRules`: undefined while loading. */
  targetRules: CardRules | null | undefined;
  incomingRules: CardRules | null | undefined;
  tagsOf: TagsOf;
  tagsFailed: boolean;
  /** Null where there is nothing to name beside the sentences. */
  facts: SwapFacts | null;
}) {
  const commanderName = facts?.commanderName ?? null;
  const [open, setOpen] = useState(false);
  const panel = useId();
  const [outTags, inTags] = [tagsOf(outgoing.id), tagsOf(incoming.id)];
  // Sentences wait for both cards' text and tags: a first answer that then changed would move the buttons under it.
  const ready = targetRules !== undefined && incomingRules !== undefined && (tagsFailed || (outTags !== undefined && inTags !== undefined));
  const all = ready ? compareSentences(sentenceCard(outgoing, targetRules, outTags), sentenceCard(incoming, incomingRules, inTags)) : [];
  const shown = shownSentences(all);
  const rest = all.filter((sentence) => !shown.includes(sentence));
  const sweeperOf: SweeperOf = (id) =>
    id === outgoing.id ? sweeperFrom(outgoing, outTags, targetRules) : sweeperFrom(incoming, inTags, incomingRules);
  const heading = facts ? sharedJob(outgoing, incoming, tagsOf, tagsFailed, facts, sweeperOf) : null;
  const jobs = sharedJobWords(matchedTags, heading, facts?.roles ?? []);
  const nothingElse = ready && rest.length === 0 && jobs.length === 0 && reasons.length === 0;
  // From lg Deck impact, beside the cards, has both cards' popularity, so the disclosure may be left with nothing.
  const onlyPopularity = popularity !== null && nothingElse;
  // Without play data it is only there once there is something for it to hold.
  const holds = popularity !== null || (ready && !nothingElse);

  const why = [
    ...(jobs.length > 0 ? [`Shared jobs: ${jobs.join(", ")}`] : []),
    ...(reasons.length > 0
      ? [`Why ${displayName(outgoing)} is up for a swap: ${reasons.map((reason) => cutReasonShortLabel[reason]).join(", ")}`]
      : []),
  ];
  const Chevron = open ? ChevronUp : ChevronDown;

  return (
    <div className="text-sm leading-snug short-phone:leading-tight long-correction:leading-tight lg:text-base lg:leading-tight">
      {/* The box's top edge is drawn either side of its heading, so nothing has to hide a line behind the words. */}
      <div className="flex">
        <span aria-hidden className={cn(BOX_EDGE, "mt-3 flex-1 rounded-tl-lg border-t border-l")} />
        <h3 className={cn(REGION_TITLE, "px-3")}>
          {holds && (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={panel}
              className={cn(FOCUS_RING, HIT_AREA_CLEAR_OF_BUTTONS, "flex cursor-pointer items-center gap-1 rounded-md lg:hidden")}
              onClick={() => setOpen((was) => !was)}
            >
              What changes
              <Chevron aria-hidden className="size-4 shrink-0 text-primary" />
            </button>
          )}
          <span className={cn(holds && "max-lg:hidden")}>What changes</span>
        </h3>
        <span aria-hidden className={cn(BOX_EDGE, "mt-3 flex-1 rounded-tr-lg border-t border-r")} />
      </div>
      <div className={cn(BOX_EDGE, "flex flex-col gap-1 rounded-b-lg border-x border-b px-2 pt-1 pb-1.5 sm:px-3")}>
        {/* Room for one line while the text and tags load, so the first to arrive moves nothing under it. */}
        <ul aria-label="What changes" className={cn(LINES, "min-h-5")}>
          {shown.map((sentence) => (
            <li key={sentence.key} className={LINE}>
              {sentence.text}
            </li>
          ))}
        </ul>
        {holds && (
          <div id={panel} className={cn("flex flex-col gap-1", !open && "max-lg:hidden", onlyPopularity && "lg:hidden")}>
            {rest.length > 0 && (
              // Not from lg, where nothing folds: a fourth line would push Keep and Swap off a laptop's screen.
              <ul aria-label="More of what changes" className={cn(LINES, "lg:hidden")}>
                {rest.map((sentence) => (
                  <li key={sentence.key} className={LINE}>
                    {sentence.text}
                  </li>
                ))}
              </ul>
            )}
            {(why.length > 0 || popularity) && (
              // From lg Deck impact has the popularity, so with nothing else here the heading goes too.
              <div className={cn("flex flex-col gap-1", why.length === 0 && "lg:hidden")}>
                <h4 className={cn(STRIP, "px-3 font-semibold sm:py-0.5")}>{WHY_GROUP}</h4>
                <ul aria-label={WHY_GROUP} className={LINES}>
                  {why.map((text) => (
                    <li key={text} className={LINE}>
                      {text}
                    </li>
                  ))}
                  {popularity &&
                    [
                      { card: outgoing, words: popularityText(popularity.outgoing, commanderName) },
                      { card: incoming, words: popularityText(popularity.incoming, commanderName) },
                    ].map(({ card, words }) => (
                      <li key={card.id} className={cn(LINE, "lg:hidden")}>
                        {displayName(card)}: {words}
                      </li>
                    ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
