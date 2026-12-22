import Image from "next/image";
import { cn } from "cn";
import { COVERAGE, sourcesColour, type DeckStatsReport, type StatLine } from "@mtg/core/journey";
import {
  Cog,
  Crosshair,
  Crown,
  Layers,
  Mountain,
  PawPrint,
  Shapes,
  Shield,
  Sparkles,
  Sprout,
  Sun,
  Trees,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { COLOR_NAMES, MANA_SYMBOL_URL } from "@/components/deck/color-identity";

/** The role rows' ids are Tagger tag UUIDs, as `app_config.deck_role_targets` seeds them. */
const RAMP_ROLE_ID = "2f3e4ad7-5e60-41b4-bdbc-653f16869cf6";
const CARD_ADVANTAGE_ROLE_ID = "a9b682a7-47ed-4d0d-8a2f-30e9d075525f";
const PROTECTION_ROLE_ID = "6e2cdc7c-b02c-4b59-a171-f93723721b79";
/** Removal is the role both coverage kinds sit inside. */
export const REMOVAL_ROLE_ID = COVERAGE[0]!.roleId;
/** The line Fix puts cards that may not be in the deck on (core's `fixLines`). */
export { LEGAL_LINE } from "@mtg/core/journey";
/** The Lands line's key: its detail carries the odds of hitting land drops. */
export const LANDS_LINE = "lands";
/** A chance of 1, shown as a percentage. */
const PERCENT = 100;
/** Rendered size of a mana symbol beside a line, in px (size-5). */
const SYMBOL_PX = 20;

interface LineMeta {
  icon: LucideIcon;
  definition: string;
  /**
   * One short line under the name on Review's fundamentals, from `lg`: what the job is, as one player tells another. It
   * says what the cards are for, never that the deck has enough of them.
   */
  blurb?: string;
  /** What being short of it can cost, hedged: a count can't show that it will. Card types have none. */
  short?: string;
}

const LINE_META: Readonly<Record<string, LineMeta>> = {
  [LANDS_LINE]: {
    icon: Mountain,
    definition: "Cards you play, one a turn, to pay for your spells.",
    blurb: "One a turn, to pay for your spells",
    short: "You may miss land drops and fall behind.",
  },
  basicLands: {
    icon: Trees,
    definition: "Plains, Islands and the other basic lands. A deck can run any number of each.",
    short: "Cards that search for a basic land may come up empty.",
  },
  [RAMP_ROLE_ID]: {
    icon: Sprout,
    definition: "Cards that get you more mana, sooner.",
    blurb: "Gets you to your big plays faster",
    short: "Your bigger spells may come out late.",
  },
  [CARD_ADVANTAGE_ROLE_ID]: {
    icon: Layers,
    definition: "Cards that get you more cards, by drawing extra ones or getting them back.",
    blurb: "More cards to play with",
    short: "You may run out of cards to play.",
  },
  [REMOVAL_ROLE_ID]: {
    icon: Crosshair,
    definition: "Cards that get rid of other players' threats, one at a time or all at once.",
    blurb: "Answers what others put down",
    short: "You may struggle to answer opposing threats.",
  },
  [PROTECTION_ROLE_ID]: {
    icon: Shield,
    definition: "Cards that keep your commander and your key pieces safe.",
    blurb: "Guards your commander and key pieces",
    short: "Your commander and key pieces may be easy to remove.",
  },
  creature: { icon: PawPrint, definition: "Cards that attack and block. An artifact creature counts here." },
  instant: { icon: Zap, definition: "Spells you can cast at almost any time, used once." },
  sorcery: { icon: Sparkles, definition: "Spells you cast on your own turn, used once." },
  artifact: { icon: Cog, definition: "Objects that stay in play. Artifact creatures count as creatures." },
  enchantment: {
    icon: Sun,
    definition: "Lasting effects that stay in play. Creatures and artifacts that are also enchantments count as those.",
  },
  planeswalker: { icon: Crown, definition: "Allies with loyalty abilities you use once a turn." },
};

/** A role the config adds later has no words of its own. */
const UNKNOWN_LINE: LineMeta = { icon: Shapes, definition: "Cards that do this job in your deck." };

const colourOf = (line: StatLine) => sourcesColour(line.key) ?? "";

/** A row's name: a colour row drops "sources", which its section's heading says. */
export const lineName = (line: StatLine): string => (line.group === "colours" ? (COLOR_NAMES[colourOf(line)] ?? line.label) : line.label);

export const lineDefinition = (line: StatLine): string =>
  line.group === "colours"
    ? `Cards that can give you ${(COLOR_NAMES[colourOf(line)] ?? "this").toLowerCase()} mana. Rocks, creatures and ramp count partly, so this is an estimate.`
    : (LINE_META[line.key] ?? UNKNOWN_LINE).definition;

/** Why a short line matters, in one line; null for card types and roles without words of their own. */
export function shortfallNote(key: string): string | null {
  const letter = sourcesColour(key);
  if (letter === null) return LINE_META[key]?.short ?? null;
  const colour = COLOR_NAMES[letter];
  return colour ? `Your ${colour.toLowerCase()} cards may be hard to cast.` : null;
}

const pct = (chance: number) => `${Math.round(chance * PERCENT)}%`;

/** "Odds: 3 lands by turn 3 93% · 4 by turn 4 80%.", for the Lands line; undefined without odds. */
export const landOdds = (byTurn: DeckStatsReport["mana"]["byTurn"]): string | undefined =>
  byTurn.length === 0
    ? undefined
    : `Odds: ${byTurn.map((b, i) => `${b.turn}${i === 0 ? " lands" : ""} by turn ${b.turn} ${pct(b.chance)}`).join(" · ")}.`;

export const lineBlurb = (line: StatLine): string | undefined => LINE_META[line.key]?.blurb;

/** `className` sizes it up where it is a focal mark (Review's fundamentals and mana sources). */
export function LineIcon({ line, className }: { line: StatLine; className?: string }) {
  if (line.group === "colours") {
    return (
      <Image
        src={MANA_SYMBOL_URL(colourOf(line))}
        alt=""
        width={SYMBOL_PX}
        height={SYMBOL_PX}
        unoptimized
        className={cn("size-5 shrink-0", className)}
      />
    );
  }
  const Icon = (LINE_META[line.key] ?? UNKNOWN_LINE).icon;
  return <Icon aria-hidden className={cn("size-5 shrink-0 text-muted-foreground", className)} strokeWidth={1.75} />;
}

/** "Find removal", "Find blue sources". A line above its range asks for a trade: more of it is what it doesn't need. */
export const findLabel = (label: string, above: boolean): string => (above ? "Find a trade" : `Find ${label.toLowerCase()}`);
