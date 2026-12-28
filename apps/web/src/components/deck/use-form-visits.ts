"use client";

import { useRef } from "react";
import { useRouter } from "next/navigation";
import { ROUND_HREF, UPGRADE_DECK_HREF } from "@/lib/constants";

/** Marks a history entry of the paste form that was reached; it lasts through a reload, as the entries around it do. */
const VISIT_KEY = "deckFormVisit";
/** The entry before it is the round, whose list is being edited. */
const OVER_ROUND = "overRound";
/** It took the place of the round's, to ask something first: the round takes it back. */
const FOR_ROUND = "forRound";
const REACHED = "reached";

/**
 * `edit`: the round's pencil. `list`: from a built deck, back to the list it was fitted to. `sentBack`: the round's page can't
 * go on, so the form takes its place. `asks`: the same, only until something about the deck is settled.
 */
type FormVisit = "edit" | "list" | "sentBack" | "asks";

const MARKS: Record<FormVisit, string> = { edit: OVER_ROUND, list: REACHED, sentBack: REACHED, asks: FOR_ROUND };

/** How the player came to the paste form: Next keeps one form for all its history entries, so each says it itself. */
export function useFormVisits() {
  const router = useRouter();
  /** The tool's own visit that is on its way. */
  const sent = useRef<FormVisit | null>(null);
  const seen = useRef(new Set<string>());
  const markNow = (): unknown => (window.history.state as Record<string, unknown> | null)?.[VISIT_KEY];

  return {
    open(visit: FormVisit) {
      sent.current = visit;
      if (visit === "sentBack" || visit === "asks") router.replace(UPGRADE_DECK_HREF);
      else router.push(UPGRADE_DECK_HREF);
    },
    /**
     * The form came on screen. `again`: an entry there was already, by Back or Forward; one from before a reload counts once
     * the tool `holdsDeck` again, as its round did the reload. `id`: Next's for the page.
     */
    arrive(id: string, holdsDeck: boolean): "again" | "byTool" | "byLink" {
      const visit = sent.current;
      sent.current = null;
      const isFirst = seen.current.size === 0;
      const isMarked = markNow() !== undefined;
      // An enlarged card's entry lies over the form's without its mark.
      const isAgain = visit === null && (isFirst ? isMarked && holdsDeck : isMarked || seen.current.has(id));
      seen.current.add(id);
      if (!isMarked) {
        window.history.replaceState({ ...window.history.state, [VISIT_KEY]: visit === null ? REACHED : MARKS[visit] }, "");
      }
      return isAgain ? "again" : visit === null ? "byLink" : "byTool";
    },
    /** The round it opens takes the form's place, so Back goes to where the way to the round began. */
    isForRound: () => markNow() === FOR_ROUND,
    /** The form's Cancel: to the round, which is the page before while its list is edited. */
    leave() {
      if (markNow() === OVER_ROUND) router.back();
      else router.push(ROUND_HREF);
    },
  };
}
