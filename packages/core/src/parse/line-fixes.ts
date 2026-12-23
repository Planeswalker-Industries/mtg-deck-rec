import type { DeckSection, ParsedLine, ResolvedLine } from '../contract';

/**
 * What the player chose for each line that matched no card, by `ParsedLine.lineNo`: the full catalog name of the card
 * it is ("Fire // Ice", so it resolves exactly), or null to skip the line.
 */
export type LineFixes = ReadonlyMap<number, string | null>;

/** The deck's sections in the order the text lists them. Commander and Deck are always written, the rest when used. */
const SECTION_HEADERS: readonly (readonly [DeckSection, string])[] = [
  ['commander', 'Commander'],
  ['companion', 'Companion'],
  ['main', 'Deck'],
  ['sideboard', 'Sideboard'],
  ['maybeboard', 'Maybeboard'],
];
const ALWAYS_WRITTEN: ReadonlySet<DeckSection> = new Set(['commander', 'main']);

/**
 * A matched line as plain text: its quantity, name and printing. Its own marks ("[Commander{top}]", "SB:") are left out,
 * since the header above it says where it goes now. A line nobody has settled stays as it was typed.
 */
function lineText({ line, resolution }: ResolvedLine): string {
  if (resolution.status !== 'resolved') return line.raw.trim();
  return [`${line.quantity} ${line.name}`, printingText(line), finishText(line)].filter(Boolean).join(' ');
}
const printingText = ({ setCode, collectorNumber }: ParsedLine) =>
  setCode ? `(${setCode})${collectorNumber ? ` ${collectorNumber}` : ''}` : '';
const finishText = ({ finish }: ParsedLine) => (finish === 'foil' ? '*F*' : finish === 'etched' ? '*E*' : '');

function sectionedText(lines: readonly { section: DeckSection; text: string }[]): string {
  return SECTION_HEADERS.flatMap(([section, header]) => {
    const own = lines.filter((l) => l.section === section).map((l) => l.text);
    return own.length > 0 || ALWAYS_WRITTEN.has(section) ? [header, ...own, ''] : [];
  }).join('\n');
}

/** Resolved lines as decklist text under their sections' headers, which reads back to the same cards and sections. */
export function decklistOf(lines: readonly ResolvedLine[]): string {
  return applyLineFixes(lines, new Map());
}

/**
 * The decklist with the player's fixes in it. A fixed line keeps its quantity and section and loses its printing, which
 * belonged to the name that wasn't read; a skipped one is gone. When the commander itself is skipped its header stays
 * with nothing under it, which `parseDecklist` can take as "ask" (`askForCommander`). Works from the resolved lines, not
 * from the text in the box: a link's text was never there.
 */
export function applyLineFixes(lines: readonly ResolvedLine[], fixes: LineFixes): string {
  return sectionedText(
    lines.flatMap((resolved) => {
      const { line } = resolved;
      const fix = fixes.get(line.lineNo);
      if (fix === null) return [];
      return [{ section: line.section, text: fix === undefined ? lineText(resolved) : `${line.quantity} ${fix}` }];
    }),
  );
}

/** The lines the player skipped, as they were pasted, in the list's order. */
export function skippedLines(lines: readonly ResolvedLine[], fixes: LineFixes): string[] {
  return lines.filter(({ line }) => fixes.get(line.lineNo) === null).map(({ line }) => line.raw.trim());
}
