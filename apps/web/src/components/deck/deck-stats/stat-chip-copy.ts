import type { ChangeMeaning, CompareMark, StatChange, StatGroup } from "@mtg/core/journey";

// The words a chip says, shown when it is tapped or hovered (owner, 2026-11-18), and Deck stats' ring tips. What moves
// comes first, then where that leaves the deck against its range. Calm, sentence case, and the same for a card added,
// cut or swapped.

/** Where a change leaves a line, against a range it can fall below or rise above. */
const RANGE_WORDS: Readonly<Record<ChangeMeaning, string>> = {
  neutral: "within the target range",
  closer: "closer to the target range",
  restored: "back in the target range",
  below: "below the target range",
  above: "above the target range",
  further: "further from the target range",
  violation: "outside the bracket’s limits",
};

/** A colour row is a minimum with no top, so it has no range to be in. */
const MINIMUM_WORDS: Readonly<Record<ChangeMeaning, string>> = {
  ...RANGE_WORDS,
  neutral: "still enough for your spells",
  closer: "closer to what your spells need",
  restored: "now enough for your spells",
  below: "below what your spells need",
  further: "further below what your spells need",
};

/** "below the target range": the words that go with a change's colour. An ignored line is never judged. */
export function meaningWords(meaning: ChangeMeaning, group: StatChange["group"], ignored = false): string {
  if (ignored) return "ignored, so not scored";
  return (group === "colours" ? MINIMUM_WORDS : RANGE_WORDS)[meaning];
}

const sentence = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;

/** A Deck stats line's chip: what the card does to the line. */
export interface CountTipInput {
  group: StatChange["group"];
  /** The line's name as Deck stats shows it: "Ramp", "Creatures", "Blue sources". */
  label: string;
  /** How the count moves; "same" where only a colour's requirement does. */
  count: "more" | "fewer" | "same";
  meaning: ChangeMeaning;
  ignored: boolean;
}

/** Groups whose lines count things ("fewer lands"); the roles are amounts ("less ramp"). */
const COUNTABLE_GROUPS: ReadonlySet<StatChange["group"]> = new Set<StatGroup>(["mana", "types", "colours"]);

/** Role names that read better another way mid-sentence; the rest are the label in lower case. */
const ROLE_NOUNS: Readonly<Record<string, string>> = {
  "Card advantage": "card draw",
};

const nounOf = ({ group, label }: Pick<CountTipInput, "group" | "label">) =>
  group === "roles"
    ? (ROLE_NOUNS[label] ?? label.toLowerCase())
    : group === "colours"
      ? label.replace(/ sources$/, " mana sources")
      : label.toLowerCase();

/** "More ramp. Closer to the target range." */
export function countTip(chip: CountTipInput): string {
  const noun = nounOf(chip);
  const less = COUNTABLE_GROUPS.has(chip.group) ? "Fewer" : "Less";
  const moved =
    chip.count === "same" ? `This changes how many ${noun} your spells need.` : `${chip.count === "more" ? "More" : less} ${noun}.`;
  return `${moved} ${sentence(meaningWords(chip.meaning, chip.group, chip.ignored))}`;
}

/** What a mark's chip means, from the card it replaces to this one. */
export function markTip({ key, tone, direction }: Pick<CompareMark, "key" | "tone" | "direction">): string {
  const up = direction === "up";
  switch (key) {
    case "cost":
      return up ? "A higher mana value than the card it replaces." : "A lower mana value than the card it replaces.";
    case "speed":
      return tone === "better"
        ? "Can be cast at instant speed. The card it replaces can’t."
        : "Sorcery speed. The card it replaces can be cast at instant speed.";
    case "body":
      if (tone === "neutral") return "A different body: one number is higher and the other lower.";
      return tone === "better" ? "A bigger body than the card it replaces." : "A smaller body than the card it replaces.";
    case "play":
      return up ? "Played more often than the card it replaces." : "Played less often than the card it replaces.";
  }
}

/** What a ring's tip is about: the line now, its whole-card range, and the line with the card on screen answered. */
export interface RingTipInput {
  group: StatGroup;
  label: string;
  value: number;
  /** Whole counts in line: `low` up to `high` (null: a minimum, no top). */
  low: number;
  high: number | null;
  zone: "severe" | "low" | "ok" | "over";
  ignored: boolean;
  /** Outside its range and counted as on target all the same (Finish). */
  met?: true | undefined;
  /** With the card on screen answered, when it moves the line. */
  preview?: { value: number; zone: "severe" | "low" | "ok" | "over"; better: boolean } | undefined;
}

/** Role names as a kind of card ("3 draw cards"); the rest are the label in lower case. */
const ROLE_CARD_NOUNS: Readonly<Record<string, string>> = { "Card advantage": "draw" };

/** "sorceries" → "sorcery", "basic lands" → "basic land", "white sources" → "white source". */
const singular = (plural: string) => (plural.endsWith("ies") ? `${plural.slice(0, -3)}y` : plural.replace(/s$/, ""));

/** "2 more ramp cards", "1 basic land": whole cards of a line's kind. */
function cardsOf({ group, label }: Pick<RingTipInput, "group" | "label">, n: number, more = false): string {
  const many = group === "roles" ? `${ROLE_CARD_NOUNS[label] ?? label.toLowerCase()} cards` : label.toLowerCase();
  return `${n} ${more ? "more " : ""}${n === 1 ? singular(many) : many}`;
}

/** What answering the card on screen does to the line, and what to do about it. */
function previewTip(tip: RingTipInput, preview: NonNullable<RingTipInput["preview"]>): string {
  const minimum = tip.group === "colours";
  const short = (zone: RingTipInput["zone"]) => zone === "low" || zone === "severe";
  const lead = `${tip.label} with this card:`;
  const below = minimum ? "below what your spells need" : "below the target range";
  if (preview.zone === "over") {
    if (tip.zone !== "over") return `${lead} above the target range. Pass if you have enough already.`;
    return preview.better
      ? `${lead} closer to the target range, still above it. Trim more later.`
      : `${lead} further above the target range. Pass if you can.`;
  }
  if (short(preview.zone)) {
    if (!short(tip.zone)) return `${lead} ${below}. Plan to add another one.`;
    return preview.better
      ? `${lead} closer to the target range, still below it. Add more later.`
      : `${lead} further ${below}. Pass, or plan to add another one.`;
  }
  if (tip.zone !== "ok") return `${lead} ${minimum ? "enough for your spells" : "back in the target range"}. This fixes it.`;
  return `${lead} ${minimum ? "still enough for your spells" : "still in the target range"}. Nothing to make up.`;
}

/**
 * A ring's tip, opened by a hover or a tap: the line, where it stands and what to do. With a card on screen that moves
 * the line, what answering it does.
 */
export function ringTip(tip: RingTipInput): string {
  // An ignored line reads as ignored whatever card is on screen: the player set it aside.
  if (tip.ignored) return `${tip.label}: ignored, so it doesn’t count toward your score. Count it to bring it back.`;
  const { preview } = tip;
  if (preview && (preview.value !== tip.value || preview.zone !== tip.zone)) return previewTip(tip, preview);
  const minimum = tip.group === "colours";
  if (tip.zone === "severe" || tip.zone === "low") {
    const need = Math.max(1, tip.low - tip.value);
    const where = minimum ? "below what your spells need" : "below the target range";
    return `${tip.label}: ${tip.zone === "severe" ? "far " : ""}${where}. Add ${cardsOf(tip, need, true)}.`;
  }
  if (tip.zone === "over" && tip.high !== null) {
    return `${tip.label}: above the target range. Taking out ${cardsOf(tip, Math.max(1, tip.value - tip.high))} brings it back in.`;
  }
  if (tip.met) return `${tip.label}: ${tip.value > tip.low ? "more" : "fewer"} than most decks run. Nothing to change.`;
  return `${tip.label}: ${minimum ? "enough for your spells" : "in the target range"}. Nothing to change.`;
}
