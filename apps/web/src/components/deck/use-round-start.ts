"use client";

import { useTransition } from "react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import type { CardId, CardSummary, DeckAnalysis, IsoDateTime } from "@mtg/core/contract";
import { needsCommanderPick } from "@mtg/core/commander";
import { missingSpendUsd, type GatedDeck } from "@mtg/core/journey";
import { ROUND_HREF, START_PARAM, START_SAVE } from "@/lib/constants";
import { loadPriceOf, requestStore } from "@/lib/shown-prices";
import { useResetWhenHidden } from "@/lib/use-reset-when-hidden";
import { useDeckSession } from "./deck-session";
import type { SubmitRead } from "./use-deck-reading";

/** A page opens at its top, wherever the one before it was scrolled to. */
const toTop = () => window.scrollTo({ top: 0, behavior: "instant" });

/**
 * From a list that was read to its round: the bracket and budget warnings, then the round's page. `at`: the page that read
 * it. The warnings are the form's, so from the round's page (a commander was picked there) they are asked on the form.
 * `linked`: a link asked for the round, so its page takes the form's place, and Back goes to where the link was.
 */
export function useRoundStart(at: "form" | "round", { linked = false }: { linked?: boolean } = {}) {
  const router = useRouter();
  const { tool, gate, copies, checkLookup, openForm } = useDeckSession();
  /** The round's page is on its way. */
  const [leaving, startLeaving] = useTransition();

  /** The player left the page: what they waited for there is let go, or it would take them to the round from elsewhere. */
  useResetWhenHidden(() => {
    const { status } = gate.now();
    // On its way to the form for a warning, the round's page leaves that to it.
    const waits = at === "form" ? status !== "form" : status === "checkingBudget";
    if (!tool.isReading() && !waits) return;
    tool.cancelRead();
    if (waits) gate.send({ type: "sentBack" });
  });

  /** The analyzed deck's round starts. */
  function beginRound(analyzed: DeckAnalysis) {
    const { thenSave } = gate.now();
    gate.send({ type: "opened" });
    checkLookup(analyzed);
    if (at === "round") {
      toTop();
      return;
    }
    const href = thenSave ? (`${ROUND_HREF}?${START_PARAM}=${START_SAVE}` as Route) : ROUND_HREF;
    startLeaving(() => (linked ? router.replace(href) : router.push(href)));
  }

  /** After a deck is read: the bracket and budget warnings, then the round. */
  function startRound({ analysis: analyzed, lines, bracket }: SubmitRead) {
    // Lines that matched no card are settled first (`LineFixList`), under the box they came from.
    if (lines.some((l) => l.resolution.status !== "resolved")) return;
    // An empty list has no round to open: the form stays.
    if (!analyzed) {
      toTop();
      checkLookup(null);
      return;
    }
    // A deck without a commander to play asks for one first (the picker); the warnings wait for the deck it picks.
    if (needsCommanderPick(analyzed.issues)) {
      beginRound(analyzed);
      return;
    }
    const deck: GatedDeck = { analysis: analyzed, lines };
    // A deck stronger than the bracket asked for is said so first: the round would bring it down (T091).
    if (bracket !== null && analyzed.estimatedBracket > bracket) {
      gate.send({ type: "overBracket", estimated: analyzed.estimatedBracket, chosen: bracket, deck });
      if (at === "round") openForm("sentBack");
      return;
    }
    void beginOrWarnBudget(deck);
  }

  /**
   * What the copies a pasted deck lacks cost (T102), the shopping list's money at the round's start, with the newest
   * price date among them. Null until the collection's copies are in, and without a collection.
   */
  function missingEntriesOf({ analysis: analyzed, lines }: GatedDeck): { card: CardSummary; quantity: number }[] | null {
    if (!copies) return null;
    const byId = new Map<CardId, CardSummary>();
    for (const { resolution } of lines) if (resolution.status === "resolved") byId.set(resolution.card.id, resolution.card);
    // The companion is one more copy to buy (T126).
    const main = analyzed.deck.cards.flatMap((c) => {
      const card = c.section === "main" || c.section === "companion" ? byId.get(c.cardId) : undefined;
      return card ? [{ card, quantity: c.section === "companion" ? 1 : c.quantity }] : [];
    });
    return [...analyzed.commanderKey.commanders.map((card) => ({ card, quantity: 1 })), ...main];
  }

  /**
   * The round starts, unless the deck's missing copies already cost more than Max to spend: that is said first. Reading a
   * store's prices can outlast the player's wish for it: Clear, Cancel, another read or another page meanwhile stops it here.
   */
  async function beginOrWarnBudget(deck: GatedDeck) {
    const asked = tool.asked();
    const spendUsd = tool.budget?.spendUsd;
    const entries = spendUsd === undefined ? null : missingEntriesOf(deck);
    if (spendUsd !== undefined && entries !== null && copies) {
      gate.send({ type: "checkingBudget" });
      let priced = entries;
      // At the store they buy from, which takes a read: the round waits for it.
      if (requestStore()) {
        const priceOf = await loadPriceOf(entries.map((e) => e.card));
        if (!tool.stillFor(asked)) return;
        priced = entries.map((e) => ({ ...e, card: priceOf(e.card) }));
      }
      const costUsd = missingSpendUsd(priced, copies);
      if (costUsd > spendUsd) {
        const asOf = priced
          .filter((e) => e.card.price && e.quantity > (copies.get(e.card.id) ?? 0))
          .reduce<IsoDateTime | null>((newest, e) => (newest === null || e.card.price!.asOf > newest ? e.card.price!.asOf : newest), null);
        gate.send({ type: "overBudget", costUsd, asOf, spendUsd, deck });
        if (at === "round") openForm("sentBack");
        return;
      }
    }
    beginRound(deck.analysis);
  }

  return { leaving, startRound, beginRound, beginOrWarnBudget };
}
