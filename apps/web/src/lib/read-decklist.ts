import type { DeckAnalysis, ImportDeckUrlResult, ParseDeckResult, ResolvedLine, Result } from "@mtg/core/contract";
import { decklistFromFile, decklistOf } from "@mtg/core/parse";
import { getApis } from "@/lib/api/client";

/** A lone link in the decklist box is imported instead of parsed. */
const DECK_LINK = /^https?:\/\/\S+$/i;

/** The site a deck's link was imported from. */
export interface ImportedFrom {
  source: ImportDeckUrlResult["source"];
  url: string;
}

export interface ReadDecklist {
  /** What the box should hold now: the text as it was read, or a link's deck as a decklist. */
  text: string;
  lines: ResolvedLine[];
  /** Null until every line matched a card. */
  analysis: DeckAnalysis | null;
  importedFrom: ImportedFrom | null;
  /** Pasted lines the reading left out as headings, though they may have been cards. They stay in `text`. */
  leftOut: readonly string[];
}

/**
 * Reads whatever the decklist box holds: a decklist, a deck's link, or an export pasted as it is in its file. Upgrade
 * and My decks' import both read through here.
 */
export async function readDecklist(boxText: string): Promise<Result<ReadDecklist>> {
  const text = decklistFromFile(boxText);
  const input = text.trim();
  const { actions } = getApis();
  const r: Result<ParseDeckResult | ImportDeckUrlResult> = DECK_LINK.test(input)
    ? await actions.importDeckFromUrl({ url: input })
    : await actions.parseDeck({ text });
  if (!r.ok) return r;
  const { lines, analysis, leftOut = [] } = r.data;
  const linked = "sourceUrl" in r.data ? { source: r.data.source, url: r.data.sourceUrl } : null;
  return { ok: true, data: { text: linked ? decklistOf(lines) : text, lines, analysis, importedFrom: linked, leftOut } };
}
