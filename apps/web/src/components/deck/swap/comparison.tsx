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
import { Button } from "@/components/ui/button";
import { displayName } from "@/lib/cards";
import { PHONE_HIT_AREA } from "@/lib/constants";
import { cutReasonShortLabel } from "@/lib/labels";
import { sweeperFrom } from "@/lib/sweepers";

/**
 * The disclosure's 44 px phone target (every Button has one), moved up 4 px: centred, its last 4 px would lie under the
 * two buttons stuck below the sentences, which leaves 40 to press.
 */
const HIT_AREA_CLEAR_OF_BUTTONS = cn(PHONE_HIT_AREA, "max-sm:after:top-[calc(50%-0.25rem)]");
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
 * Under the two compared cards: up to three true sentences about what changes, then "Why this suggestion?" with the rest
 * of them and what the suggestion came with, where there is any of that. Only what the suggestion carries is shown: no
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

  return (
    <div className="flex flex-col items-center gap-1 lg:gap-0.5">
      {/* Room for one line while the text and tags load, so the first to arrive moves nothing under it. */}
      <ul
        aria-label="What changes"
        className="flex min-h-5 flex-col items-center text-center text-sm leading-snug text-balance short-phone:leading-tight long-correction:leading-tight lg:text-base lg:leading-tight"
      >
        {shown.map((sentence) => (
          <li key={sentence.key}>{sentence.text}</li>
        ))}
      </ul>
      {holds && (
        <Button
          type="button"
          size="sm"
          variant="link"
          aria-expanded={open}
          aria-controls={open ? panel : undefined}
          // scroll-mb: on a phone, brought into view by Tab, it clears the buttons stuck to the foot of the screen.
          className={cn("max-sm:scroll-mb-32 lg:h-6", HIT_AREA_CLEAR_OF_BUTTONS, onlyPopularity && "lg:hidden")}
          onClick={() => setOpen((was) => !was)}
        >
          Why this suggestion?
          {open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
        </Button>
      )}
      {holds && open && (
        <div id={panel} className={cn("flex w-full flex-col gap-3 border-t border-seam pt-3 text-sm", onlyPopularity && "lg:hidden")}>
          {rest.length > 0 && (
            <ul aria-label="More of what changes" className="flex flex-col gap-1">
              {rest.map((sentence) => (
                <li key={sentence.key}>{sentence.text}</li>
              ))}
            </ul>
          )}
          {jobs.length > 0 && <p>Shared jobs: {jobs.join(", ")}</p>}
          {reasons.length > 0 && (
            <p>
              Why {displayName(outgoing)} is up for a swap: {reasons.map((reason) => cutReasonShortLabel[reason]).join(", ")}
            </p>
          )}
          {popularity && (
            <dl className="flex flex-col gap-2 lg:hidden">
              {[
                { card: outgoing, words: popularityText(popularity.outgoing, commanderName) },
                { card: incoming, words: popularityText(popularity.incoming, commanderName) },
              ].map(({ card, words }) => (
                <div key={card.id} className="flex flex-col gap-0.5">
                  <dt>{displayName(card)}</dt>
                  <dd className="text-muted-foreground">{words}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </div>
  );
}
