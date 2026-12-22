"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import Link from "next/link";
import type { Route } from "next";
import { Pencil } from "lucide-react";
import type { Bracket, CardSummary, DeckAnalysis, RecContext } from "@mtg/core/contract";
import { MAX_DECK_NAME_CHARS } from "@mtg/core/schemas";
import { CEDH_BRACKET } from "@mtg/core/commander";
import { CommanderArt, CompanionName } from "@/components/cards/commander-plate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { displayName } from "@/lib/cards";
import { DECK_BAR_HEIGHT_VAR, DECK_NAME_TITLE, PHONE_HIT_AREA, TEXT_LINK, FOCUS_RING } from "@/lib/constants";
import { BRACKETS, bracketLabel, collectionModeLabel } from "@/lib/labels";
import { ColorIdentity } from "./color-identity";
import { TournamentSwitch } from "./start-settings";
import type { CollectionMode } from "./use-deck-tool";
import { ErrorText } from "@/components/ui/error-text";
import { PageTour } from "@/components/tour/page-tour";
import { OpenDeckError, OpenDeckMenu } from "@/components/decks/open-deck-bar";
import type { OpenDeck } from "./use-deck-tool";

const COLLECTION_MODES: CollectionMode[] = ["first", "only", "off"];
/** The height the bar's slice of art is centred on: the best for faces across commanders of different framings. */
const BAR_ART_POSITION = "object-[center_18%]";
/**
 * The bar's art at full brightness. On phones the name and pips lie over it, so its fade starts past them; from `lg`
 * they mostly end before it, so it is clear of the fade sooner than a header's.
 */
const BAR_ART = cn(BAR_ART_POSITION, "brightness-100");
const BAR_ART_FADE =
  "[mask-image:linear-gradient(to_right,transparent_15%,black_70%)] lg:[mask-image:linear-gradient(to_right,transparent,black_40%)]";

/**
 * The deck's name, which renames it when tapped: an input in its place, written on Enter or when focus leaves, put
 * back on Escape. A failed rename keeps the input open with the reason.
 */
function DeckName({ name, onRename }: { name: string; onRename: (name: string) => Promise<string | null> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Escape puts the name back; the blur that follows as the input goes must not write it after all. */
  const cancelled = useRef(false);

  async function commit() {
    if (draft === null || busy || cancelled.current) return;
    const trimmed = draft.trim();
    if (!trimmed || trimmed === name) {
      setDraft(null);
      setError(null);
      return;
    }
    setBusy(true);
    const failed = await onRename(trimmed);
    setBusy(false);
    setError(failed);
    if (failed === null) setDraft(null);
  }

  if (draft === null) {
    return (
      <h2 className={`${DECK_NAME_TITLE} min-w-0 truncate text-(--wood-ink) text-on-art`}>
        <button
          type="button"
          title="Rename deck"
          aria-label={`Rename deck: ${name}`}
          onClick={() => {
            cancelled.current = false;
            setDraft(name);
          }}
          className={`${FOCUS_RING} max-w-full truncate rounded-sm text-left decoration-dotted underline-offset-4 hover:underline`}
        >
          {name}
        </button>
      </h2>
    );
  }
  return (
    <form
      className="flex min-w-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        void commit();
      }}
    >
      <Input
        autoFocus
        aria-label="Deck name"
        value={draft}
        maxLength={MAX_DECK_NAME_CHARS}
        disabled={busy}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          cancelled.current = true;
          setDraft(null);
          setError(null);
        }}
        className="h-8 text-base font-semibold"
      />
      {error && <ErrorText className="text-xs">{error}</ErrorText>}
    </form>
  );
}

/**
 * Sticky summary of the deck being analyzed, a dark strip in the `wood` scope like the header: its name (tap to rename,
 * fixed light ink) over the commander's art, as BuildView's header has it, the colour pips (which open the commander's page), and the two knobs that change recommendations (bracket
 * and collection) on the right. Kept to two lines (three with a companion's name) so the swipe view below it has the screen on a phone. Game Changers follow the bracket
 * (`defaultIncludeGameChangers`), so they have no control of their own.
 */
export function DeckBar({
  analysis,
  context,
  companion = null,
  deckName,
  onRename,
  coverage,
  onBracketChange,
  competitive,
  onCompetitiveChange,
  collectionMode,
  onCollectionModeChange,
  onEditDecklist,
  saveSlot,
  openDeck,
  collectionImportHref = "/collection/import?next=/upgrade",
}: {
  analysis: DeckAnalysis;
  context: RecContext;
  /** The deck's companion (T126): it shares the art strip with the commanders, and its name sits under the deck's. */
  companion?: CardSummary | null;
  /** What the deck is called: the open deck's name, one the player gave it, or its commanders'. */
  deckName: string;
  /** Renames the deck; resolves to an error message, or null when it worked. */
  onRename: (name: string) => Promise<string | null>;
  /** Upgrade's current deck coverage, on the second line beside the colours. */
  coverage?: ReactNode;
  onBracketChange: (bracket: Bracket) => void;
  /** Bracket 5's Tournament (cEDH) switch, beside the Bracket while bracket 5 is chosen. */
  competitive: boolean;
  onCompetitiveChange: (on: boolean) => void;
  /** null when there's no saved collection; the bar then links to the collection import. */
  collectionMode: CollectionMode | null;
  onCollectionModeChange: (mode: CollectionMode) => void;
  /** Opens the decklist box. Left out while the box is already open. */
  onEditDecklist?: (() => void) | undefined;
  /**
   * The Deckbuilder's bar: the colours move up beside the name, the card count takes the second line, and this (Save)
   * takes the collection select's place, which moves into the builder's search panel.
   */
  saveSlot?: ReactNode;
  /** The saved deck the tool is editing: its save status beside the name, with Deck page and Close deck. */
  openDeck?: { deck: OpenDeck; onClose: () => void } | undefined;
  /** Return to the initiating deck after a successful collection import. */
  collectionImportHref?: Route;
}) {
  const building = saveSlot !== undefined;
  const commanders = analysis.commanderKey.commanders;
  const bar = useRef<HTMLDivElement>(null);

  // Sticky surfaces below the bar read its height from a CSS variable, since the bar's height changes with the
  // commander's name and the controls wrapping. Removed on unmount, so pages without the bar fall back to 0.
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty(DECK_BAR_HEIGHT_VAR, `${el.offsetHeight}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty(DECK_BAR_HEIGHT_VAR);
    };
  }, []);

  const commanderName = commanders.map(displayName).join(" and ");
  const { slug, deckCount } = analysis.commanderKey;
  const commanderPage = slug && deckCount > 0 ? (`/commander/${slug}` as Route) : null;
  // The pips lead to the commander's page, when they have one; the name is the deck's, and renames it.
  const pips = commanderPage ? (
    <Link
      href={commanderPage}
      aria-label={`${commanderName}: commander page`}
      title={`${commanderName}: commander page`}
      className={cn(PHONE_HIT_AREA, `${FOCUS_RING} inline-flex shrink-0 rounded-sm transition-opacity hover:opacity-85`)}
    >
      <ColorIdentity identity={analysis.colorIdentity} size="bar" />
    </Link>
  ) : (
    <ColorIdentity identity={analysis.colorIdentity} size="bar" className="shrink-0" />
  );

  return (
    <div
      ref={bar}
      data-deck-bar=""
      data-tour={building ? undefined : "journey.bar"}
      // From lg the name spans the bar's two rows with the colours beside it, and the two controls stack on the right.
      className="wood sticky top-0 isolate z-30 -mx-4 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 overflow-hidden border-b border-(--wood-bar-rule) bg-(--wood-bar)/95 px-4 py-1.5 backdrop-blur-sm lg:grid-cols-[minmax(0,max-content)_max-content_minmax(max-content,1fr)] lg:gap-x-4"
    >
      {/* The journey's tour opens on this bar; the Deckbuilder's bar is no journey. */}
      {!building && <PageTour id="journey" />}
      {/*
        The bar is a thin slice of the art: taken a little above a header's, where faces sit, and narrower from lg, which
        shows more of the picture's height.
      */}
      <CommanderArt commanders={commanders} companion={companion} className={cn("-z-10 lg:w-3/5", BAR_ART_FADE)} artClassName={BAR_ART} />
      {/* In the Deckbuilder the colours sit beside the name. The companion's name goes under it (T126). */}
      <div className="flex min-w-0 flex-col lg:col-start-1 lg:row-span-2 lg:row-start-1">
        <div className="flex min-w-0 items-center gap-2">
          <DeckName key={deckName} name={deckName} onRename={onRename} />
          {openDeck && <OpenDeckMenu deck={openDeck.deck} onClose={openDeck.onClose} />}
          {building && pips}
        </div>
        {companion && <CompanionName companion={companion} className="block truncate text-xs text-(--wood-ink)/85 text-on-art" />}
      </div>
      {/* At bracket 5 the Tournament switch shares the Bracket's place, so the bar keeps its height. */}
      <div className="flex items-center gap-3 justify-self-end lg:col-start-3 lg:row-start-1">
        {context.bracket === CEDH_BRACKET && <TournamentSwitch on={competitive} onChange={onCompetitiveChange} compact />}
        <Select value={String(context.bracket)} onValueChange={(value) => onBracketChange(Number(value) as Bracket)}>
          <SelectTrigger aria-label="Bracket" size="sm">
            {/* The trigger says which bracket in a few characters; the list spells each one out. */}
            <SelectValue>Bracket {context.bracket}</SelectValue>
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            {BRACKETS.map((b) => (
              <SelectItem key={b} value={String(b)}>
                {bracketLabel[b]}
                {b === analysis.estimatedBracket ? " (estimated)" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="flex min-w-0 items-center gap-2 text-xs text-(--wood-muted) text-on-art lg:col-start-2 lg:row-span-2 lg:row-start-1">
        {!building && (
          <>
            {pips}
            {coverage}
          </>
        )}
        {onEditDecklist && (
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Edit decklist" title="Edit decklist" onClick={onEditDecklist}>
            <Pencil aria-hidden className="size-3.5" />
          </Button>
        )}
      </p>
      {building ? (
        <div className="justify-self-end lg:col-start-3 lg:row-start-2">{saveSlot}</div>
      ) : collectionMode === null ? (
        <Link
          href={collectionImportHref}
          className={cn(
            TEXT_LINK,
            "inline-flex h-7 items-center justify-self-end rounded-md bg-sleeve px-2.5 text-xs font-semibold lg:col-start-3 lg:row-start-2",
          )}
        >
          Add collection
        </Link>
      ) : (
        <Select value={collectionMode} onValueChange={(value) => onCollectionModeChange(value as CollectionMode)}>
          <SelectTrigger aria-label="My collection" size="sm" className="justify-self-end lg:col-start-3 lg:row-start-2">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            {COLLECTION_MODES.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {collectionModeLabel[mode]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {openDeck && <OpenDeckError deck={openDeck.deck} />}
    </div>
  );
}
