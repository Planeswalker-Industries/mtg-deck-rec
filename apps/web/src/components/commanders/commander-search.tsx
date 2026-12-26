"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import type { CardSearchHit } from "@mtg/core/contract";
import { enterTarget } from "@mtg/core/search";
import { CommanderPicker } from "@/components/rater/commander-picker";
import { searchHref } from "@/lib/constants";

/** A commander's page where it leads decks; else its card page, which offers to build it. */
const pageOf = ({ card, hasCommanderPage }: CardSearchHit): Route =>
  hasCommanderPage ? (`/commander/${card.slug}` as Route) : (`/card/${card.slug}` as Route);

/**
 * The Commanders page's search: a commander typed by name goes to its page on Enter, anything else to the results for
 * commanders, and a suggestion to its own page.
 */
export function CommanderSearch() {
  const router = useRouter();

  function submit(q: string, hits: readonly CardSearchHit[]) {
    const first = hits[0];
    const target = first
      ? enterTarget(
          q,
          hits.map((hit) => hit.card),
          first.card.id,
        )
      : null;
    router.push(first && target && target.kind !== "results" ? pageOf(first) : searchHref(q, { forCommander: true }));
  }

  return <CommanderPicker label="Find a commander" onPick={(_card, hit) => router.push(pageOf(hit))} submit={submit} />;
}
