import { DECK_EXPORT_TARGETS, type DeckExportTargetId } from "@mtg/core/parse";

/** The destination a deck's `?format=` names, or undefined for one we don't write. */
export const deckExportTarget = (format: string | null) => DECK_EXPORT_TARGETS.find((target) => target.id === format);

/** Where a deck's download lives: beside its page, so the same visibility rules apply to both. */
export const deckExportHref = (commanderSlug: string, code: string, format: DeckExportTargetId): string =>
  `/decks/${encodeURIComponent(commanderSlug)}/${encodeURIComponent(code)}/export?format=${format}`;
