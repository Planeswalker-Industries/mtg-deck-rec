import type { Bracket, CardCategory, CommanderKeyRef, CorpusConfidence, CutReason, PartnerKind, SwapResult, TagMatch } from "@mtg/core/contract";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Under a minute old reads as "just now": a clock that ticks in seconds on a cached page would only look wrong. */
const JUST_NOW_MS = MINUTE_MS;
/** Past a week, a count of days reads worse than the date. */
const AGE_AS_DATE_MS = 7 * DAY_MS;

export const cardCategoryLabel: Record<CardCategory, string> = {
  creature: "Creatures",
  instant: "Instants",
  sorcery: "Sorceries",
  artifact: "Artifacts",
  enchantment: "Enchantments",
  planeswalker: "Planeswalkers",
  battle: "Battles",
  land: "Lands",
};

/** The build start's second commander field, named for what joins a commander of each partner kind. */
export const partnerFieldLabel: Record<PartnerKind, { label: string; placeholder: string }> = {
  partner: { label: "Partner", placeholder: "Add a partner (optional)" },
  partner_with: { label: "Partner", placeholder: "Add its partner (optional)" },
  partner_qualified: { label: "Partner", placeholder: "Add a partner (optional)" },
  friends_forever: { label: "Partner", placeholder: "Add a partner (optional)" },
  choose_background: { label: "Background", placeholder: "Add a Background (optional)" },
  // A Background can't lead alone, so this one isn't optional.
  background: { label: "Commander", placeholder: "Pick who chooses this Background" },
  doctor: { label: "Doctor's companion", placeholder: "Add a companion (optional)" },
  doctors_companion: { label: "Doctor", placeholder: "Add a Doctor (optional)" },
};

export const cutReasonLabel: Record<CutReason, string> = {
  NOT_LEGAL: "Not legal in Commander",
  OUTSIDE_COLOR_IDENTITY: "Outside your commander's colors",
  LOW_SYNERGY: "Rarely played with this commander",
  ROLE_REDUNDANT: "Deck already has plenty of these",
  GAME_CHANGER_EXCLUDED: "Game Changer",
  OVER_BRACKET_GC_LIMIT: "Too many Game Changers for this bracket",
  OVER_BRACKET_MLD: "Mass land denial isn't allowed in this bracket",
  OVER_BRACKET_COMBO: "Part of a combo above this bracket",
  OVER_BRACKET_EXTRA_TURNS: "Too many extra turns for this bracket",
  LOW_AFFINITY: "Doesn't go with the rest of the deck",
  HIGH_MANA_VALUE: "Expensive to cast",
  NOT_OWNED: "Not in your collection",
  COMPANION_CONDITION: "Breaks your companion's condition",
};

/** Fits under a card tile on a phone. */
export const cutReasonShortLabel: Record<CutReason, string> = {
  NOT_LEGAL: "Not legal",
  OUTSIDE_COLOR_IDENTITY: "Off-color",
  LOW_SYNERGY: "Low synergy",
  ROLE_REDUNDANT: "Redundant",
  GAME_CHANGER_EXCLUDED: "Game Changer",
  OVER_BRACKET_GC_LIMIT: "Over GC limit",
  OVER_BRACKET_MLD: "Land denial",
  OVER_BRACKET_COMBO: "Combo over bracket",
  OVER_BRACKET_EXTRA_TURNS: "Extra turns",
  LOW_AFFINITY: "Off-plan",
  HIGH_MANA_VALUE: "High mana value",
  NOT_OWNED: "Not owned",
  COMPANION_CONDITION: "Breaks companion",
};

/** Reasons that make a cut necessary rather than optional. */
export const HARD_CUT_REASONS: ReadonlySet<CutReason> = new Set([
  "NOT_LEGAL",
  "OUTSIDE_COLOR_IDENTITY",
  "GAME_CHANGER_EXCLUDED",
  "OVER_BRACKET_GC_LIMIT",
  "OVER_BRACKET_MLD",
  "COMPANION_CONDITION",
]);

export const emptySwapMessage: Record<NonNullable<SwapResult["emptyReason"]>, string> = {
  NO_TAGS_ON_TARGET: "We don't know what this card does yet, so we can't suggest replacements for it.",
  NOTHING_OWNED_FITS: "No valid swaps right now.",
  NO_CANDIDATES: "No legal replacements fit this deck.",
};

/** The deck bar's collection choices. */
export const collectionModeLabel: Record<"off" | "first" | "only", string> = {
  first: "Owned first",
  only: "Owned only",
  off: "Ignore it",
};

/** Every bracket, lowest first, for the bracket choices. */
export const BRACKETS: readonly Bracket[] = [1, 2, 3, 4, 5];

export const bracketLabel: Record<Bracket, string> = {
  1: "1 Exhibition",
  2: "2 Battlecruiser",
  3: "3 Clash",
  4: "4 High-Power",
  5: "5 Unlimited",
};

type DeckCounts = Pick<CommanderKeyRef, "commanders" | "deckCount" | "borrowedDeckCount">;

export const formatDeckCount = (count: number) => `${count.toLocaleString("en-US")} deck${count === 1 ? "" : "s"}`;

/** "just now", "5 min ago", "2 h ago", "3 days ago", then the date ("Nov 3, 2026"). A date in the future reads as now. */
export function formatAge(date: Date, now: Date = new Date()): string {
  const age = now.getTime() - date.getTime();
  if (age < JUST_NOW_MS) return "just now";
  if (age < HOUR_MS) return `${Math.floor(age / MINUTE_MS)} min ago`;
  if (age < DAY_MS) return `${Math.floor(age / HOUR_MS)} h ago`;
  if (age < AGE_AS_DATE_MS) {
    const days = Math.floor(age / DAY_MS);
    return `${days} day${days === 1 ? "" : "s"} ago`;
  }
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

const withCommanders = (key: DeckCounts) => (key.commanders.length > 1 ? "these commanders" : "this commander");

/** " (plus 88 more with one of them)" when decks were borrowed from other pairings, otherwise empty. */
function borrowedNote(key: DeckCounts): string {
  if (!key.borrowedDeckCount) return "";
  const more = key.borrowedDeckCount.toLocaleString("en-US");
  return key.commanders.length > 1 ? ` (plus ${more} more with one of them)` : ` (plus ${more} more with it and a partner)`;
}

/** "30 decks with these commanders (plus 88 more with one of them)". */
export function commanderDecksPhrase(key: DeckCounts): string {
  return `${formatDeckCount(key.deckCount)} with ${withCommanders(key)}${borrowedNote(key)}`;
}

/** "Only 30 decks with this commander so far", or "No decks with this commander yet". */
export function fewDecksPhrase(key: DeckCounts): string {
  return key.deckCount === 0 ? `No decks with ${withCommanders(key)} yet${borrowedNote(key)}` : `Only ${commanderDecksPhrase(key)} so far`;
}

export function confidenceMessage(confidence: CorpusConfidence, key: DeckCounts): string {
  switch (confidence) {
    case "full":
      return `Based on ${commanderDecksPhrase(key)} and what each card does.`;
    case "low":
      return `Based on ${commanderDecksPhrase(key)}. That's limited data, so card function counts for more.`;
    case "none":
      return `Based on what each card does. ${fewDecksPhrase(key)}.`;
  }
}

/** The jobs a replacement shares with its target, each once; a match through a broader tag names both. */
export function jobLabels(matches: readonly TagMatch[]): string[] {
  const labels = matches.map((m) => (m.distance === 0 || !m.via ? m.candidateTag.label : `${m.via.label} (${m.candidateTag.label})`));
  return [...new Set(labels)];
}
