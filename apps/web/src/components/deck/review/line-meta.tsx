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
/** The four counts the built page leads with, in this order: what every deck needs. */
export const HEADLINE_LINES: readonly string[] = [LANDS_LINE, RAMP_ROLE_ID, CARD_ADVANTAGE_ROLE_ID, REMOVAL_ROLE_ID];
/** A chance of 1, shown as a percentage. */
const PERCENT = 100;
/** Rendered size of a mana symbol beside a line, in px (size-5). */
const SYMBOL_PX = 20;

interface LineMeta {
  icon: LucideIcon;
  /** How its cards are counted, where a player could count them otherwise. What a card type or a job is goes unsaid. */
  counting?: string;
  /** What being short of it can cost, hedged: a count can't show that it will. Card types have none. */
  short?: string;
  /** What having too many can cost, hedged the same way. */
  over?: string;
}

const LINE_META: Readonly<Record<string, LineMeta>> = {
  [LANDS_LINE]: {
    icon: Mountain,
    short: "You may not have enough land for your spells.",
    over: "You're more likely to be Land Locked from here.",
  },
  basicLands: {
    icon: Trees,
    short: "Cards that search for a basic land may come up empty.",
    over: "Hybrid lands would offer more utility.",
  },
  [RAMP_ROLE_ID]: {
    icon: Sprout,
    short: "You can get your bigger spells out faster with more ramp.",
    over: "You have more than enough Ramp.",
  },
  [CARD_ADVANTAGE_ROLE_ID]: {
    icon: Layers,
    short: "You may run out of cards in hand.",
    over: "You may have to discard the cards you draw from here.",
  },
  [REMOVAL_ROLE_ID]: {
    icon: Crosshair,
    short: "You may struggle to answer opposing threats.",
    over: "You may have answers but few threats of your own.",
  },
  [PROTECTION_ROLE_ID]: {
    icon: Shield,
    short: "Your commander and key pieces may be easy to remove.",
    over: "You may hold protection with nothing to protect.",
  },
  creature: { icon: PawPrint, counting: "An artifact creature counts here." },
  instant: { icon: Zap },
  sorcery: { icon: Sparkles },
  artifact: { icon: Cog, counting: "Artifact creatures count as creatures." },
  enchantment: { icon: Sun, counting: "Creatures and artifacts that are also enchantments count as those." },
  planeswalker: { icon: Crown },
};

/** A role the config adds later has no words of its own. */
const UNKNOWN_LINE: LineMeta = { icon: Shapes };

const colourOf = (line: StatLine) => sourcesColour(line.key) ?? "";

/** A row's name: a colour row drops "sources", which its section's heading says. */
export const lineName = (line: StatLine): string => (line.group === "colours" ? (COLOR_NAMES[colourOf(line)] ?? line.label) : line.label);

/** How a line's cards are counted; undefined where it goes without saying. */
export const countingNote = (line: StatLine): string | undefined =>
  line.group === "colours" ? "Rocks, creatures and ramp count partly, so this is an estimate." : LINE_META[line.key]?.counting;

/** What a line off its range can cost, in one line; null for card types and roles without words of their own. */
export function offCost(key: string, over: boolean): string | null {
  const letter = sourcesColour(key);
  if (letter === null) return LINE_META[key]?.[over ? "over" : "short"] ?? null;
  const colour = COLOR_NAMES[letter];
  return colour ? `Your ${colour.toLowerCase()} cards may be hard to cast.` : null;
}

const pct = (chance: number) => `${Math.round(chance * PERCENT)}%`;

/** "Odds: 3 lands by turn 3 93% · 4 by turn 4 80%.", for the Lands line; undefined without odds. */
export const landOdds = (byTurn: DeckStatsReport["mana"]["byTurn"]): string | undefined =>
  byTurn.length === 0
    ? undefined
    : `Odds: ${byTurn.map((b, i) => `${b.turn}${i === 0 ? " lands" : ""} by turn ${b.turn} ${pct(b.chance)}`).join(" · ")}.`;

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
